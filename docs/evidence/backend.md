# Backend regression evidence

[Task board](../tasks.md) · [Gate registry](../../tests/README.md) · [Handoff format](../handoff.md)

## Assignment

The backend regression contributor took the concurrency and recovery portions of tasks 04B–04C, 05A and 05C–05D, and the push subscription boundary from 09A. The coordinator owns production code and integration sign-off. The test run used working-tree changes on base `b6f52d7`, with local Docker PostgreSQL and Redis and the isolated `TEST_DATABASE_URL`. Each new test creates a unique fixture match with automatic simulation disabled. The existing shared demo and any external push provider are outside these fixtures.

## Result

| Gate | Expected scenario | Observed | Scope |
| --- | --- | --- | --- |
| PRED-1 | Queue a pick and a first wide behind a PostgreSQL row lock in both orders. | PostgreSQL reported both real waiters. Prediction-first produced one pending row. Delivery-first produced 409 and zero picks. The wide advanced sequence and runs with zero legal balls. | Both F3 lock orders passed. |
| PRED-2, PRED-3 | End a one-run chase with a wide after one legal delivery. Grade open picks, void the next over and reset the visible board in cycle two. | Points were 10, 3 and 0. The unplayed pick stayed void with null points and timestamp. Retrying settlement kept the original rows. Sequence advanced to 15 and the new-cycle outbox event carried an empty board. The old personal results remained available. | Partial chase, void, retry, reset and history passed. |
| WS-2 | Hold the replay read after the hub captures its head. Commit two more balls, then publish reordered notifications, a duplicate and a late commentary patch. | Raw socket delivered sequence 1–5 exactly once with cumulative scores 0, 1, 5, 11 and 12. One patch preceded `synced` at 5. The next live ball arrived at 6 with its original timestamp. | F5 interleaving passed alongside the existing lost-tail case. |
| WS-3 | Disconnect a replaying client while its query is held. Suppress pong from another client and let a healthy client continue. On fresh real connections, inject buffered bytes above 1 MiB and an asynchronous send error into two isolated server peers. | The stalled replay closed before receiving frames. The heartbeat terminated the no-pong client. The injected backlog peer closed with 1013 and the injected send-error peer terminated with 1006. The healthy peer received both committed deliveries in order. | Heartbeat and replay-close passed over real sockets. Backpressure threshold and send failure passed with injected transport faults. |
| HTTP-3 X04/X05 | Create, renew and revoke a synthetic push subscription, then try the same operations as another fan. | HTTP create 201, owner renewal 200 and foreign renewal 403. Foreign delete returned 204 and left the row active. Owner delete returned 204 and set the revocation timestamp. | HTTP and persistence passed. A real device notification remains a separate check. |

## Reproduce

```sh
node node_modules/vitest/vitest.mjs run --no-file-parallelism tests/integration/prediction-race.test.ts tests/integration/realtime-race.test.ts tests/contract/push.test.ts
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/vitest/vitest.mjs run tests/integration/realtime-race.test.ts
```

The initial focused Vitest run passed six cases across three files and TypeScript exited successfully. The follow-up realtime run passed all three cases, including the new fault-injection test. The fixtures isolate the match state, keep provider credentials out of the tests and clean up the fixture rows. The replay test gates the timing of one query. PostgreSQL supplies each returned row. The backpressure test forces the byte threshold on a live socket, with saturation of a real network buffer outside this check.

## Handoff

The coordinator can rerun the unit, integration and contract suites and review which portions of each gate have evidence. To revert these test changes, drop the three new test suites, the shared match fixture and the synthetic push option in the test harness. The tests require no production migration or data rollback.
