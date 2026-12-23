# PostgreSQL design and transaction boundaries

[Architecture](../../ARCHITECTURE.md) · [Server flows](../../apps/server/README.md) · [Fixtures](../../tests/fixtures/README.md)

## Durable records

Use Drizzle migrations with foreign keys and checks. All times are UTC timestamps with time zone. Use UUID primary keys unless a row names a different key. Denormalized JSON projections are versioned and rebuildable. Preserve immutable historical identifiers.

| Table | Columns and constraints | Access pattern |
| --- | --- | --- |
| `users` | `id, email, password_hash, name, role, created_at`. Unique canonical email. Role fan by default, fan/admin only. | Login by canonical email. Resolve signed user ID to current role on protected writes. |
| `matches` | Text `id` PK, `title, team_a, team_b, status, current_innings, overs_limit, match_cycle, created_at`. Add `last_seq` bigint default 0, `next_delivery_at, score_state, next_prediction, roster_version`. | Lock by ID. Check positive cycle/limit, innings 1 or 2, status live/innings_break/completed. Demo remains live. |
| `rosters` | `match_id, version, team, position, player_name, can_bowl`. Key match/version/team/position. Unique name per version and team. | Seed 11 ordered players per team. Keep versions immutable once used. |
| `balls` | See delivery table below. Unique `(match_id, seq)`. | Ascending suffix via unique B-tree. Additional index `(match_id, match_cycle, innings, over_number, seq)` for settlements and facts. |
| `predictions` | `id, match_id, match_cycle, user_id, innings, over, bucket, status, points_awarded, scored_at, created_at`. Unique `(match_id, match_cycle, user_id, innings, over)`. | Index match/cycle/innings/over/status for settlement and match/user/cycle for history. |
| `chat_messages` | `id, match_id, user_id, user_name, text, created_at`. Only approved text, trimmed 1–300. | Index `(match_id, created_at DESC, id DESC)`. Return latest N in chronological order. |
| `innings_summaries` | `id, match_id, match_cycle, innings, through_seq, summary_text, highlights_json, created_at`. Unique match/cycle/innings. | Validate JSON array length exactly three and nonempty strings. |
| `outbox` | `id, event_key, match_id, kind, related_seq, payload, created_at, available_at, lease_until, lease_owner, attempts, dispatched_at`. Unique event_key. | Partial pending index by availability and creation order. Store safe event data or a stable reference. |
| `jobs` | `id, job_key, kind, match_id, match_cycle, innings, through_seq, state, available_at, lease_owner, lease_until, attempts, last_error_code, completed_at`. Unique job_key. | Index runnable state and availability. Never put raw provider replies or secrets here. |
| `push_subscriptions` | `id, user_id, match_id, endpoint, p256dh, auth, created_at, revoked_at`. Unique match/endpoint. | Restricted access, encrypted sensitive values, indexed active subscriptions by match. Bonus only. |
| `push_deliveries` | `subscription_id, match_id, seq, state, attempts, updated_at`. Composite key subscription/match/seq. | Per-wicket retry accounting. Bonus only. |

All match and user references are foreign keys. Preserve scored history on account disablement. Add a composite reference to the closing ball wherever `through_seq` identifies a delivery. Avoid cascading away replay history. Positive integers for cycles and over numbers. Migrations and queries must consistently quote the SQL identifier `over` or map it to `over_number` and expose `over` on the wire.

### Delivery fields

| Group | Columns | Invariants |
| --- | --- | --- |
| Identity | `id, match_id, seq, match_cycle, innings, over_number, ball_in_over, is_legal` | Positive seq, cycle and over. Legal slot 1–6. Illegal slot 0–5. The illegal slot is completed legal deliveries in this over. |
| Participants | `striker_name, non_striker_name, bowler_name, roster_version` | Participants are those **before** the outcome. Distinct batters. |
| Runs | `runs_off_bat, extras_runs, extras_type, total_runs` | Nonnegative integers, total equals sum. One type among none/wide/no_ball/bye/leg_bye. Legal exactly when type is neither wide nor no_ball. |
| Dismissal | `is_wicket, wicket_type, dismissed_batter` | Both details null on no dismissal, both present otherwise. Check allowed combinations in the pure reducer. |
| Read model | `score_after, slot_after, commentary, commentary_source, created_at, server_timestamp` | Snapshot and next slot immutable. Commentary and its provenance are the only late fields. Preserve original millisecond timestamp. |

Prediction checks constrain buckets to the three literal strings. Pending and void rows have null points and scored_at. Scored rows require 0, 3 or 10 and a scored_at timestamp. A points value of zero is a result.

## Transaction A · append

1. Begin a short transaction, lock the match row for update, then read database wall time. A scheduled call with a future due time exits without changes. Recheck after waiting on a lock.
2. Read the committed state. If the previous ball closed an innings or cycle, derive the starting state for this delivery. Keep the same match ID. Reserve `last_seq + 1` inside the transaction. A rollback must not consume it.
3. Generate the delivery, run the reducer and compute the next slot. Store the ball and its immutable projection. Update the locked match head, visible cycle, innings and due time. Record the original timestamp as close to commit as possible.
4. Settle the actual over if necessary and void unreachable slots. Write durable outbox events in causal order. A board event uses the closing seq, and the first ball of a fresh cycle also triggers a board reset.
5. Commit, release the lock and wake the relay. Rollback means no score, seq increment, points, outbound work or broadcast survives. A crash after commit is recoverable via polling.

## Transaction B · prediction

Take the **same match row lock first**, derive the nearest admissible slot, confirm zero recorded deliveries for it and check any stale-cycle header. Insert the authenticated user's row. The unique constraint settles concurrent duplicates. Only map a violation of this constraint to duplicate 409. If the first ball committed first, return locked 409. There is no time-of-check gap between validation and insert.

## Transaction C · relay and jobs

Claim short batches using row locks with skip-locked semantics and expiring leases. Commit the claim before doing I/O. Use a stable per-event key such as `ball/demo/42` or `summary/demo/3/2`. Avoid parallel publication of successive balls in one room, and defensively repair reordered notifications at the hub.

After the ball is handed to the local hub and Redis publication is attempted, atomically mark handoff and create unique runnable jobs for commentary, completed innings and live wickets as applicable. On a Redis error keep a separately keyed publication-retry outbox record with its own deadline. That retry can only publish the original envelope, never activate jobs. Peer repair must work without a successful republish. A worker result and its outgoing patch commit together. [Worker policy](../../apps/worker/README.md) specifies stale-lease behaviour.

## Reads, retention and recovery

- Use a coherent view for Match, recent rows, score and slot. For long histories capture head H, then keyset-page `since < seq <= H` in ascending order. Keep one valid JSON array for H05. A streaming failure aborts the response so clients can retry. Never report a truncated success.
- Use a read-only repeatable snapshot to build facts or standings tied to a specific seq. No model calls while a transaction is open. Derive summary facts from the closing prefix even when the match has moved on.
- Never reset the sequence by reseeding. Bootstrap with an empty match and counter 0 once. On restart compare the stored head with the highest committed ball. Flag mismatches for repair and rebuild derived projections from ordered rows before resuming.
- Keep all ball history addressable. Plan partitioning and storage monitoring as it grows. Compact delivered outbox and completed jobs only after the retry horizon and with retained result keys preventing redelivery. Test backup restoration into an isolated database.
- Migration proof requires an empty install, repeat seed, an upgrade with a populated demo, uniqueness violations, a forced rollback and a replay-to-projection comparison. Record query plans on a long history to catch full scans on cursor reads.
