# Krikbuzz Live architecture

[Home](README.md) · [Assumptions](docs/requirements.md) · [File map](docs/structure.md) · [Wire formats](packages/contracts/README.md)

**Design status** · proposed for implementation. The diagrams describe responsibilities and ordering. They are not deployment evidence.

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

## Read next by concern

- [Schema, transactions and outbox](packages/db/README.md) and [cricket state machine](packages/cricket/README.md)
- [Server workflows](apps/server/README.md), [replay and repair](docs/realtime.md) and [background work](apps/worker/README.md)
- [Model guardrails](packages/ai/README.md), [browser state](apps/web/README.md) and [interaction design](DESIGN.md)
- [Deployment and diagnostics](infra/README.md), [acceptance gates](tests/README.md) and [100,000-fan walkthrough](docs/walkthrough.md)
