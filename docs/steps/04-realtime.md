# Step 04 · Realtime delivery and two instances

[Previous](03-simulator.md) · [Board](../tasks.md) · [Next](05-predictions.md)

**Entry** · a live, durable demo with a reliable suffix reader. Read [replay protocol](../realtime.md), [W01](../../packages/contracts/README.md), [relay transactions](../../packages/db/README.md), [operations](../../infra/README.md) and [load protocol](../../tests/README.md).

## 04A · Relay and pub/sub

- Claim pending events with recoverable leases and a per-room ordered dispatch policy. Wake on commit and poll for abandoned work. Serialize once for a room, deliver locally and publish to Redis. Deduplicate self-echoes and retries.
- Keep the handoff point explicit for later job activation. An unpublished retry must not duplicate a score or block future jobs indefinitely.
- **Check** crash before dispatch and again after local dispatch but before marking completion. Observe the same committed ball once per healthy peer. Pause Redis and demonstrate a peer receiving the missing tail through room head reconciliation.

## 04B · Socket lifecycle

- Mount the exact upgrade path, validate match and cursor, attach a membership record, manage heartbeat liveness and enforce byte limits. Make cleanup idempotent on error, close, timeout and shutdown.
- **Check** bad cursor and unknown match close with 1008. A deliberately stalled receiver, missing pong and abrupt close release resources while an independent fast observer continues normally. Verify separation between two match IDs.

## 04C · Replay correctness

1. Implement replaying, draining and live states exactly as in the protocol. Read bounded pages through a captured head. Keep the last sent sequence distinct from the client's last applied cursor.
2. Put a deterministic test barrier between the captured head and the replay read. Inject F5. Also send a ball at the final drain transition, cancel a socket during replay and run a full-history join crossing F2.
3. **Check** inspect raw wire frames before any client deduplication. Compare delivery seq, original timestamp and per-ball score with stored snapshots. Preserve side events while dropping duplicate balls. A missing notification cannot require a later ball to trigger repair.

## 04D · Two nodes

- Configure the scale profile with shared PostgreSQL and Redis, distinct instance names, one proxy and two active socket upstreams. Confirm both schedulers consult the same due time.
- **Check** maintain direct observers on A and B as well as through the proxy. Prove distribution from sanitized upstream logs. Move a reconnecting client from A to B and observe the same suffix. Restart an instance mid-run.

## 04E · Load harness

- Build `npm run test:realtime` to use the full test protocol. Capture timestamps at receipt, compare to the original serverTimestamp, and reconcile with HTTP history. Export a complete client-by-sequence matrix and ten replay comparisons.
- **Check** deliberately remove a sample from a test report, duplicate one and add a single 1,000 ms measurement. The analyzer must fail each case. Run with all 50 clients for real.

## Exit

Run `python verification.py --step 04` and the scale profile. Attach WS-1 through WS-3, SCALE-1, LOAD-1 and LOAD-2 evidence. Demonstrate 50 live receivers, ten 15-second disconnects, p99 and maximum below 1,000 ms. Repeat later with real chat, board, commentary, summaries and provider delays. Do not certify a live link from local results.
