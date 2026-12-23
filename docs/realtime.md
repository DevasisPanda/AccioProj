# WebSocket replay, fan-out and recovery

[Wire catalogue](../packages/contracts/README.md) · [Architecture](../ARCHITECTURE.md) · [Load protocol](../tests/README.md)

## Invariants

Each match owns one consecutive committed sequence starting at 1. The client persists the **last applied** delivery, the server tracks the last ball enqueued for that socket, and each local room tracks a contiguous committed high-water mark. These are different numbers. A successful socket write cannot prove the phone rendered anything.

State progresses through validating, replaying, draining, live and closed. The connection owns a bounded pending queue, lastSentSeq, an ordered sender, liveness flags and cancellation state. Create a room only after validating the match. Subscribe to Redis at startup and confirm readiness or begin DB repair before accepting connections.

## Exact join procedure

1. Parse the W01 parameters. Reject invalid match or cursor with 1008. Register the socket in its room as `REPLAYING` **before** reading the replay head. During this state every matching notification enters the pending queue. Initialize lastSentSeq to the supplied since.
2. Read the committed match head H from PostgreSQL. If since exceeds H, close with 1008 and remove membership. Query all `since < seq <= H` in ascending pages, initially 256 rows. The fixed H makes a long replay finite. A live arrival during the query is also captured in the queue.
3. For each replayed delivery emit its ball event with that row's score_after, slot_after and original serverTimestamp. Assert seq equals lastSentSeq + 1. Advance after the ordered writer accepts the frame. Respect buffered bytes while paging. Stop immediately on close.
4. Enter `DRAINING`. Keep queueing arrivals. Detach a batch, order its ball events by seq and discard any at or below lastSentSeq. If the next is higher than expected, fetch the missing committed range first. Never advance across a hole. Retry a transient read within a bounded deadline, otherwise close for resumption.
5. Apply queued side events after their referenced balls. Deduplicate chat by ID and summaries by cycle/innings. Collapse board updates to the latest revision per cycle and commentary by seq. A patch for an older seq can still be useful. **Do not filter all events using lastSentSeq.**
6. Repeat until the queue is empty. In one synchronous event-loop segment perform the final empty check, enqueue `synced` with the lastSentSeq and set `LIVE`. No await or network round trip is allowed in this final transition. New arrivals now use the same ordered writer.
7. A live duplicate is ignored. An unexpected higher seq re-enters buffering and backfills before the new frame. A closed socket cancels reads, drops queued references and leaves the room exactly once.

### Worked interleaving

| Time | Database or relay | Socket outcome |
| --- | --- | --- |
| t0 | Fan reconnects with 40 | Registered and buffering |
| t1 | Capture H = 43. Delay the read. | No live sends |
| t2 | Notifications for 43, 45, 44 and duplicate 44 arrive | Queued with patch for 42 |
| t3 | Read returns 41–43 | Send 41, 42, 43 with individual scores |
| t4 | Drain | Drop duplicate 43, send 44 and 45 once, patch 42 |
| t5 | Empty check and transition | Send synced through 45 |
| t6 | Commit 46 | Send 46 once |

A delayed Redis callback arriving after the flip is still subject to the duplicate and gap checks. Reproduce this example with [F5](../tests/fixtures/README.md).

## Local broadcast and scale

- Serialize a public payload once per event per process and reuse it for all eligible live sockets. Never perform a per-socket query, JSON conversion or synchronous network wait in the normal fan-out loop. Isolate send errors.
- Send committed events locally and publish to `krikbuzz:match:<matchId>`. Each node pattern-subscribes to `krikbuzz:match:*` using a dedicated subscriber connection. Include a stable event key for the internal envelope. Discard local echoes and repeated notifications. Strip internal metadata before forwarding.
- Redis Pub/Sub can lose messages while a subscriber is disconnected. [Redis delivery semantics](https://redis.io/docs/latest/develop/pubsub/) explain why the database is the replay authority. Reconcile the heads of active rooms against PostgreSQL in a batched poll about every 250 ms and immediately after resubscription. A later ball must never be required to detect a missing tail.
- When a room is created, establish its baseline head while joins are buffering. Serialize room repairs. For missing ranges, fetch once per room and route through the same ordered logic, including to replaying sockets. A new join always does its own cursor comparison.
- After a known subscriber gap, refresh recent commentary, latest board, summaries and chat via stored reads. One option is to recycle affected sockets with 1012 so the normal client resync performs these reads. Non-ball events have no guaranteed full-history replay.
- Use a single writer for each socket. Bounded delays for handoff, network, Redis and event-loop scheduling are measured by the live test. The local fallback is development-only. G1 requires two confirmed upstreams and shared Redis.

## Slow or broken connections

Chosen starting thresholds require profiling. Ping every 20 s and terminate a connection that has failed to pong by the next heartbeat. Track unacknowledged pings, close/error events and idle room counts. On shutdown use a retryable close and a grace period.

For a replay, pause fetching above 512 KiB buffered and resume below 128 KiB. For a sustained backlog above 1 MiB, a pending queue beyond 512 events or no progress for 10 s, close that peer with 1013. The browser resumes from the last applied seq. Test with a deliberately stalled receiver plus healthy peers. Large valid replays must make bounded progress without an artificial row cap.

## Client obligations

Persist the cursor with its matching score. Do not advance on commentary, board or synced. If the server returns 1008, re-read match metadata once and repair an invalid local cursor. Surface an unknown match instead of looping. For transient failures retry at 0.5, 1, 2 and 5 seconds with jitter. The [web guide](../apps/web/README.md) covers initial entry, offline state and side-event reconciliation.
