# Krikbuzz Live architecture

[Home](README.md) · [Assumptions](docs/requirements.md) · [File map](docs/structure.md) · [Wire formats](packages/contracts/README.md)

**Implementation status** · Implemented and verified across unit, PostgreSQL 16/Redis 7 integration, API contract, Playwright + Axe E2E, Python runner, and GitHub Actions CI (latest green run on `986836c`). Public HTTPS/WSS and physical-device push/voice proofs remain tracked separately in [README.md](README.md).

## One scorebook, several readers

PostgreSQL keeps the ordered deliveries, decisions and approved messages. A small Node application serves HTTP and WebSockets. A separate worker handles delayed tasks. Both server instances can attempt a tick, but one transaction reserves a due delivery. This keeps the first deployment simple and allows the two-instance exercise without exchanging process-local state.

```mermaid
flowchart LR
  Fan["React web client and service worker"] -->|HTTPS and WSS| Edge["Nginx"]
  Edge --> A["Express and ws A"]
  Edge --> B["Express and ws B in scale profile"]
  A -->|transactions and reads| DB[("PostgreSQL")]
  B -->|transactions and reads| DB
  A <-->|room events and limits| R[("Redis")]
  B <-->|room events and limits| R
  Worker["Job worker"] <-->|lease work and store results| DB
  Worker -->|commentary and summaries| L["Configured LLM"]
  A -->|moderation and Ask| L
  B -->|moderation and Ask| L
  Worker -->|wickets| P["Push provider"]
```

**Single node** uses the same commit, relay and replay logic. When Redis is deliberately disabled for local development, a process-local room adapter and matching single-process limiter replace Redis. The worker always writes completed work to the database outbox. It never needs room membership.

## Module interfaces

| Module | Caller supplies | Returns or guarantees | Owns internally |
| --- | --- | --- | --- |
| Cricket | Ordered validated deliveries or a previous state and one delivery | A pure scorecard and transition flags | Legal count, strike, dismissals, boundaries, chase and rates |
| Match writer | Match ID, source (scheduled or authorized manual), injected simulation inputs | One committed ball with immutable score and slot, or no tick due | Row lock, sequence, simulation, settlement and outgoing work |
| Match reader | Match ID and optional cursor | Consistent head, match snapshot or complete ordered suffix | Snapshot reads, projections, chunking |
| Prediction writer | Authenticated user, target tuple and bucket | Accepted prediction or exact rejection | Same lock as delivery, deduplication, scoring and void policy |
| Room hub | Socket, match ID and cursor, or a committed event | Ordered ball frames and typed updates | Replay queue, gap recovery, fan-out and cleanup |
| Chat | Authenticated user, match and text | Approved stored message, quota wait or rejection | Atomic rate limit and two-step moderation |
| Fact builder and answerer | Question plus consistent stored projections | Grounded text or refusal | Intent restrictions, fact references and rendering |
| Job worker | Durable leased job with stable key | One visible result or recorded retry/fallback | Provider deadlines, validation, late writes and push |
| Browser store | Snapshot and typed events | Coherent displayed score, feed, connection and actions | Cursor, deduplication, cache and resync |

Use plain domain values across the interfaces. Give the simulator a seeded or production random source. Give the AI layer a real provider or a controlled test provider. Keep transaction and socket policy close to the callers that need it. Do not expose ORM rows to the browser.

## A single delivery

```mermaid
sequenceDiagram
  participant S as Scheduler or admin
  participant D as PostgreSQL
  participant R as Relay on server
  participant H as Local and peer hubs
  participant F as Fan
  participant W as Async worker
  S->>D: Lock match and recheck due time
  S->>D: Append seq, score, settle if closed, write outbox
  D-->>S: Commit all changes
  S-->>R: Wake relay, also polled for recovery
  R->>H: Dispatch ball locally and publish to Redis
  H-->>F: Ordered ball plus snapshot
  R->>D: Record handoff and activate durable work
  W->>D: Lease ready job and read frozen delivery
  W->>W: Generate and verify line within deadline
  W->>D: Save once and append commentary outbox event
  R->>H: Dispatch patch
  H-->>F: Update matching ball in place
```

The relay hands the ball to fan-out before a commentary job becomes runnable. It does not wait for individual client acknowledgements. A client in replay receives the ball before a patch for it or recovers the final line from storage. No provider request holds the match lock or runs in the delivery path.

## Timing and consistency

- Target a ball every 2 s. The three-second limit includes over ends, both innings transitions and loop boundaries. Use a database due time and short polling with commit wakeups. Record maximum inter-append interval under healthy operation.
- Initial per-ball latency budget for measurement is 100 ms for the final write and commit, 100 ms for relay wakeup, 100 ms for publication and hub delivery and 500 ms for network and client receipt. This leaves 200 ms of headroom. These are planning allocations. Measure actual end-to-end time from the original persisted timestamp. Never reset the clock at broadcast.
- Events may be delivered more than once internally. Per-match consecutive `seq` plus the last applied cursor prevents double application on clients. Delivery order alone does not order chat, AI or boards. Those have independent merge keys.
- Reconstruct the score as of any historical delivery using its saved snapshot. Rebuild derived state by replaying the pure reducer and compare it with projections. Read score and `latestSeq` from the same database view.
- No client holds a database connection while idle. Share a bounded pool, page long reads by sequence and release connections between pages. Use a fixed head for replay. Do not cap the rows returned for a valid history request.
- A successful write is durable before HTTP success or room broadcast. Cross-instance messages are a fast path. Database repair is mandatory even when a lost event is the last one sent.

## Failure policy

| Failure | Immediate behaviour | Recovery and evidence |
| --- | --- | --- |
| Database unavailable | Stop writes and return a sanitized unavailable response. Never emit invented balls. | Reconnect, reread the head and due time, resume one tick without a recovery burst. Record cadence breach. |
| Relay crashes after commit | Committed outbox record survives. | Another poller claims expired work. Replay and room cursors discard duplicate delivery attempts. |
| Redis disconnect | Local fan-out and durable replay continue. Shared rate limits in scale mode fail closed. | Active rooms reconcile from PostgreSQL. Reconnect, resubscribe and refresh non-ball reads. |
| Provider timeout | Score remains live. Use verified template, supported fact lookup or moderation policy. | Track fallback rates and run a real provider check before a live AI claim. |
| Slow phone or huge replay | Bound buffered bytes and pending items. Protect other sockets. | Resume from the last applied sequence, page replay and reconcile recent patches. |
| Browser goes offline | Retain the latest score and label its age. Disable stale writes. | Rejoin with saved cursor, merge replay, then enable actions. |
| Two schedulers race | The second observes the updated due time after locking. | One scheduled commit for the slot. Check across restarts and two nodes. |

## Data model

PostgreSQL 16 stores all durable state (migrations under `packages/db/migrations/`):

- **`users`:** canonical lowercase unique `email`, Argon2id `password_hash`, `role` (`fan` | `admin`).
- **`matches`:** match metadata, monotonic `last_seq` (`bigint`), `match_cycle`, `current_innings`, `overs_limit`, `next_delivery_at`, cached `score_state`, and `next_prediction`.
- **`rosters`:** immutable versioned 11-player rosters per team with `can_bowl`.
- **`balls`:** append-only authoritative deliveries with unique `(match_id, seq)`, strict legality/extras/dismissal checks, immutable `score_after` & `slot_after`, and async-patched `commentary`.
- **`predictions`:** unique `(match_id, match_cycle, user_id, innings, over_number)`, buckets `0-5`/`6-10`/`11+`, status `pending` | `scored` (`0`/`3`/`10`) | `void`.
- **`chat_messages`:** approved-only fan messages (`1–300` Unicode code points), indexed `(match_id, created_at DESC, id DESC)`.
- **`innings_summaries`:** unique `(match_id, match_cycle, innings)` with composite FK to the closing ball and exactly 3 grounded highlights.
- **`outbox` / `jobs`:** durable event handoff (`event_key` unique, partial pending index) and leased background tasks (`commentary`, `summary`, `push`) with retry caps.
- **`push_subscriptions` / `push_deliveries`:** account-bound Web Push endpoints and per-wicket deduplication ledger.

## Key trade-offs

| Decision | Benefit | Trade-off |
| --- | --- | --- |
| PostgreSQL monotonic `seq` + `FOR UPDATE` / `FOR SHARE` locks instead of Redis counters | Zero lost/duplicated balls across restarts, cycles, and multi-instance races; atomic prediction lock | Write throughput serializes per match; fine for live cricket (~0.5 writes/s), needs partitioning at massive match counts |
| Buffer-and-drain WebSocket replay (`REPLAYING -> DRAINING -> LIVE`) | Gapless, duplicate-free client catch-up without dropping live events during catch-up | Reconnecting spikes hit DB replay reads; mitigated by keyset pages, bounded buffers, and optional Redis replay cache at 100k scale |
| Redis fail-closed chat limiter + shared AI budgets | Cross-instance quota accuracy (`5/10 s`) and protection against burning paid/free LLM quotas | If Redis is down, chat returns `503` rather than allowing unthrottled spam; live balls and reads stay up |
| Deterministic server fact sheets + closed moderation schema | Prevents hallucinated statistics and contradictory `{allowed:true, category:"threat"}` replies | Conservative refusal on open-ended questions outside the supported intent catalogue |
| Free-tier single Docker service on Render | `$0` hosting for demo/evaluation with built-in Postgres + Valkey/Redis via `render.yaml` | Sleeps after 15 min idle (~30–60 s cold start) and free Postgres expires after 30 days (needs external Postgres or refresh before 31 Jan) |
| Keeping `tsx` in runtime Docker image | Zero build-step duplication across workspace TypeScript packages | Slightly larger image/boot time until `@krikbuzz/*` emits compiled JS |

## Read next by concern

- [Schema, transactions and outbox](packages/db/README.md) and [cricket state machine](packages/cricket/README.md)
- [Server workflows](apps/server/README.md), [replay and repair](docs/realtime.md) and [background work](apps/worker/README.md)
- [Model guardrails](packages/ai/README.md), [browser state](apps/web/README.md) and [interaction design](DESIGN.md)
- [Deployment and diagnostics](infra/README.md), [acceptance gates](tests/README.md) and [100,000-fan walkthrough](docs/walkthrough.md)
