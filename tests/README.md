# Verification matrix

[Plan](../IMPLEMENTATION_PLAN.md) · [Fixture book](fixtures/README.md) · [Orchestrator specification](../verification.py.md) · [Wire contract](../packages/contracts/README.md)

**Planned acceptance checks only.** Every gate is currently unrun. The table is the canonical gate registry. An author must show the action, observed values and failures for the assigned gate. A command that discovers zero tests fails.

## Test layers

| Suite | Future root entry point | Environment |
| --- | --- | --- |
| Static | `npm run check` | Locked install, lint, types, boundary checks and build |
| Unit | `npm run test:unit` | Vitest, fixed clocks, seeded tickets and provider doubles |
| Integration | `npm run test:integration` | Disposable real PostgreSQL, Redis and separately connected clients |
| Contract | `npm run test:contract` | Fresh real HTTP and WS listeners. Literal external requests. |
| Realtime | `npm run test:realtime` | Running demo, native WS clients, independent history and timing capture |
| Browser | `npm run test:e2e` | Playwright, browser accessibility checks and manual observation |
| Provider | `npm run test:providers` | Configured real provider, sanitized test inputs and recorded outcomes |
| Runner | `npm run test:runner` | Python CLI with controlled success, failure, timeout and missing-suite cases |
| Default | `npm test` | At minimum unit, integration and contract. Make controlled fixtures self-contained. |
| Release | `python verification.py --profile release` | All applicable gates, same revision, candidate origin, live and manual evidence |

Tests that pause time, insert fixtures, inject failures, inspect rows or stop processes run locally against an isolated stack. Do not add debugging endpoints to the public demo. Run live measurements against an authorized deployment without modifying match timing.

## Gate registry

| ID | Setup and action | Required observation |
| --- | --- | --- |
| BASE-1 | Fresh install, check script registration and schema examples, inspect browser bundle inputs, run runner self-tests | Strict checks pass. Invalid samples and missing secrets fail clearly. Runner cannot report success for missing checks. |
| DB-1 | Migrate empty store, seed twice once available, insert duplicate keys, force rollback, restart and rebuild | Constraints reject invalid rows. Rollback consumes no seq. Stored head and all projections match rebuild. Seed preserves live records. |
| SCORE-1 | Feed each F1 prefix through full and incremental scoring. Add leg-bye, no-ball boundary and run-out cases. | Match every total, legal count, slot, striker, wickets, batter and bowler result including 0.5 → 1.0. |
| SCORE-2 | Run F2 plus tenth wicket, tie, exact quota and chase on an illegal delivery | Correct target and required rate, one closure per innings, clean reset with continuous seq |
| HTTP-1 | H01–H03 on a real port and negative H10 calls | Exact health and auth keys and statuses. Sanitized DB outage. H10 401/403 without side effects. |
| AUTH-1 | Signup with role injection, duplicate email variants and concurrent signup, login success and wrong credentials | Only fan on public signup, one canonical email, secure non-plaintext hash, generic 401, stable public projection |
| AUTH-2 | Missing, malformed, expired, changed signature, wrong audience, stale admin role and current fan tokens | Invalid identity 401, non-admin 403, no writes. Valid seeded admin passes guard. |
| SIM-1 | Run default boot in real time for at least 60 s and cross boundaries in a shortened isolated game | First healthy delivery and all subsequent gaps ≤3,000 ms. Weighted outcomes and roster rules work independently under fixed tickets. |
| SIM-2 | Race scheduled ticks across two database connections, invoke real admin once, restart near F2 rollover | One append per due slot, one per manual action, no backwards seq, no duplicate or missing keys. Outbox and score agree. |
| HTTP-2 | H04, H05, successful and rejected H10. Query omitted, zero, equal, future, malformed and cross-cycle cursors and a long suffix. | Active demo, correct scores, ordered complete suffix, empty future result, required status codes. Historical rows retain original timestamp. |
| WS-1 | W01 with default cursor, empty history, unknown match, bad cursor and two rooms | Ordered valid JSON, isolation by ID, 1008 on invalid input and a sync marker after replay |
| WS-2 | F5 with a stalled query, reordered callbacks, overlapping replay, missing tail and disconnection while draining | Exactly the expected sequences on the raw wire. Correct historical scores, late patch, no live overtaking. |
| WS-3 | Suppress pong, stall one peer, trigger send failure, close during query and repeat joins | Healthy sockets unaffected. Dead peers, timers, listeners and queues released. Buffer limits enforced. |
| SCALE-1 | Connect to both upstreams and edge. Pause a subscriber, inject duplicate notifications and recover. | Shared events reach both nodes once logically. Head repair recovers a lost final ball. One scheduler wins. Repeat with all event types after producers exist. |
| LOAD-1 | Execute the live protocol below on single and dual profiles, then authorized live link | 50 synchronized participants, every expected live pair present exactly once, all latencies <1,000 ms, p99 and max reported |
| LOAD-2 | Disconnect ten for 15 seconds. Rejoin with independent cursors while live balls continue. | Ten exact ordered suffixes, no forward jump, no replay duplicates and 40 uninterrupted readers |
| PRED-1 | F3 plus omitted bearer, unsupported bucket, invalid number, far-future tuple, first wide and stale cycle | Exact 400/401/409 responses. One successful insert per eligible tuple. Both row-lock orders proven. |
| PRED-2 | F1–F3, all nine matrix cells, partial chase, void pick and settlement retry | 10/3/0 once only. Extras included. A zero score remains distinct from a void. |
| PRED-3 | F4 and multi-user private history, then a cycle change | Expected order, same public WS/HTTP rows, no private leak, one board reset and previous personal result retained |
| CHAT-1 | F6 with multiple processes and simultaneous requests, then single-node fallback | Five accepted attempts, sixth 429 with correct body and Retry-After. No provider call for the sixth. Correct expiration and isolation. |
| CHAT-2 | Fresh accounts for local block, model block, malformed model response, timeout and normal banter | 422 and safe reason on abuse. No stored row or frame. Banter approved. Unknown unavailable classification returns 503. |
| CHAT-3 | Submit valid chat and whitespace, 301 characters, max length and non-string. Join another match and reload latest 50. | 201 only for valid approved messages. IDs agree between POST, history and room. Chronological history and no other-room delivery. |
| AI-1 | F7 with delayed, failed and invalid model, two workers competing and process restart under load | Ball precedes model work, live delivery remains <1 s, each ball eventually has one valid line, durable retry and patch. |
| AI-2 | Ask for leaders, tied scores, bowlers, extras and named player against frozen F1 and F2 scopes | Exact value, entity and units equal independent SQL. No accidental cross-cycle, cross-innings or later-ball data. |
| AI-3 | Ask weather, career record, future, unsupported innings, ambiguous player and instruction injection | H09 200 answer with an explicit refusal and no fabricated stats. Empty question 400, missing facts handled honestly. |
| AI-4 | Real configured provider with valid structured output, abuse decision, Ask, commentary and summary | Record actual validated model successes and fallback counts for each operation. A deterministic double cannot pass. |
| AI-5 | End each innings including a very short chase. Delay completion across rollover and retry the same job. | One stored scoped summary and corresponding event, exactly three supported highlights and correct history |
| UI-1 | Render mobile and desktop, empty/loading/error states, long names, keyboard, reduced motion and screen reader | No overflow, clipping or inaccessible controls. Wicket announced once. Screenshots and manual accessibility notes. |
| UI-2 | Login, logout, expiry, fan/admin actions, pick, points, chat, 422, 429 and Ask refusal | Correct status, focus, pending states, safe retry, private data cleared and controls role-appropriate |
| UI-3 | F8, socket drop, old callback, duplicate delivery, late commentary and new cycle | Last applied cursor preserved, no double increments, correct sync banner, no stale live label |
| BONUS-1 | Install shell, close app, block network, reopen saved match then restore network | Offline labelled score survives reload, no queued writes, ordered catch-up, no private cache |
| BONUS-2 | Opt in, generate an authorized live wicket, reconnect, unsubscribe, expire a subscription | Notification on supported device, no new intent from replay, retirement and denial handled |
| BONUS-3 | Use real browser speech input, edit transcript and submit. Deny microphone and disable support. | Same H09 path and answer, optional exact readback, functional text fallback |
| HTTP-3 | Independent suite calls H01–H10, W01 and X01–X05, including unmodified minimal evaluator requests | Contract coverage map and exact bodies, security, authorization and error paths. Report optional capability limits separately. |
| RUN-1 | Clean boot, seed rerun, health, restart, scale profile, worker recovery, CI and verifier self-test | Documented commands reproducible without hidden local state. Failure returns nonzero, secrets absent from output. |
| REL-1 | Repeat all required gates on one revision and live smoke/load on its deployment. Inspect evidence and walkthrough. | No skipped mandatory checks. Public target, revision, observations, measured bounds and limitations recorded. |

## Browser capability checks

Run `npm run build` and `python verification.py --step 08 --timeout 180` with the test stores available. The [capability suite](e2e/capabilities.spec.ts) supplies speech callbacks, a reserved subscription and local Chrome push events. The service worker, notification registration, signup and Ask use the built application. BONUS-2 and BONUS-3 each require a second, manual device record for release.

For an opted-in device on the candidate origin, subscribe as a fan. Observe a new wicket, check the displayed teams and score against the same sequence, and open the notification. Disconnect and replay the wicket, confirm that no second notification arrives, then disable alerts. For speech, dictate a cricket question, edit the transcript and submit. Compare the spoken answer with the displayed answer. Deny permission and repeat the question using the keyboard. Record the browser, device, revision, time, outcome and sanitized evidence for each feature.

## 50-client protocol

1. **Preflight.** Record candidate revision, origin, profile, UTC start time, region and host clock uncertainty. Verify H01, H04 demo, cadence and original serverTimestamp. Prefer synchronized hosts. If uncertainty could change a verdict, mark the timing result inconclusive. Never correct samples by subtracting an arbitrary offset.
2. **Join.** Start 50 independent real sockets on the public W01 path. Exercise omitted since separately. For a long-running demo, initialize the load clients at the same recent H04 head and ensure all have completed replay. Log raw frames before client deduplication. Give each socket a fixed ID. Confirm both upstreams for G1 through sanitized connection logs.
3. **Establish a common window.** After every client is synchronized, capture start head S. Store every observed ball's match, seq, serverTimestamp and receive time immediately at the socket callback. For at least 30 consecutive new balls require the complete Cartesian product of 50 clients and each seq after S. Do not infer expected balls only from what the sockets saw.
4. **Disconnect.** After a common boundary, intentionally close clients 41–50 and save each last applied cursor. Keep clients 1–40 running. Use a monotonic 15 s timer per dropped client. Verify that new deliveries actually occurred. Reconnect with its saved cursor. Track replay and sync separately. A fresh empty state is a failure.
5. **Resume.** For each reconnect record the server sync head R. Compare raw frames from saved cursor + 1 through R against H05, including any balls created during the replay. Verify exactly once and ascending. For uninterrupted peers require every sequence throughout. After all clients resync, capture another common head and measure at least ten more consecutive live deliveries for all 50.
6. **Close the observation window.** Record end head E via HTTP while clients are still connected. Wait a bounded grace period to observe late frames, retaining their true latency. Fetch H05 from S and restrict the oracle to seq ≤ E. Require consecutive integers, unique IDs, expected cadence and actual attendance. Validate each individual connection's full contiguous history, including transitions between common windows. Count unexpected disconnects as failures.
7. **Calculate.** For each live sample compute receipt time minus the original ball.serverTimestamp. Include uninterrupted readers during the dropout and each returning reader after its sync. Never count intentional offline or replay age as live latency. Sort samples and use nearest-rank p99, rank `ceil(0.99 × N)`. Report min, median, p95, p99, max and worst client/seq. Any missing, duplicate, misordered or ≥1,000 ms live pair fails. Negative values indicate a clock issue requiring a corrected rerun.
8. **Repeat.** Run locally with real provider latency or a forced 5 s stall to demonstrate isolation, in two-node mode and on the authorized live link. Record runs independently. A fast local run cannot certify the live link.

## Evidence discipline

Save the expected and observed counts by client, raw timing matrix, replay suffix diff, aggregate percentiles, maximum inter-ball gap and a short failure trace. Redact tokens, rejected chat, push endpoints and model keys. Capture the seed and time controls for deterministic tests. Record manual device, browser, assistive technology, steps and observations for each capability. Follow the [handoff format](../docs/handoff.md).
