# Local implementation evidence

This report records development and acceptance checks on the local workspace. See the [verification matrix](../../tests/README.md) for the scope of each gate and the [walkthrough](../walkthrough.md) for the three evaluation questions.

## Runtime

The project uses Node 22 and Python 3.11. PostgreSQL 16 and Redis 7 ran in Docker with a separate PostgreSQL test database. The Compose scale build ran `npm ci` from the checked-in lockfile, built the Vite bundle and started both API containers, the worker, and two Nginx listeners. The application and `/api/health` returned HTTP 200 on both loopback listeners.

| Command or check | Observation |
| --- | --- |
| `npm run build` | Static browser bundle, manifest and service worker built successfully. |
| `npm run check` | Strict TypeScript and ESLint passed. |
| `npm test` | On revision `e5c6c26`, 30 unit, 13 PostgreSQL integration and 16 black-box API and socket contract tests passed. |
| `npm run test:runner` | 21 Python verification runner tests passed. |
| `npm run test:e2e` | Eleven Chrome tests passed across the browser runs. Coverage includes mobile and desktop layouts, keyboard controls, authentication, prediction, chat, grounded Ask, forced reconnect, closed-tab offline recovery, synthetic push delivery and speech permission handling. |
| `docker compose --profile scale up -d --build` | Fresh image build passed. Both API containers reported healthy. |
| `docker compose --profile scale up -d --no-build proxy proxy-scale` | Proxies came up on loopback ports 8080 and 8081. |
| `npm run test:providers` | AI-4 requires a configured real provider. Local execution uses degraded mode. |

## Local delivery and replay measurements

Each run used 50 sockets, 30 live deliveries before the disconnect stage, ten clients disconnected for 15 seconds, and ten deliveries after all clients had returned. The harness compared socket deliveries with PostgreSQL history via the HTTP API.

| Local target | Run ID | Live pairs | p99 | Maximum | Largest ball interval | Exact reconnects |
| --- | --- | --- | --- | --- | --- | --- |
| Single native server | `ac141fca-f993-40e1-b86c-b4fe6c70fd5b` | 2,280/2,280 | 70 ms | 75 ms | 2,123 ms | 10/10 |
| Two native servers with shared PostgreSQL and Redis | `2dcfdd75-034b-4c1d-95f8-b2094c9fcc8a` | 2,280/2,280 | 826 ms | 828 ms | 2,796 ms | 10/10, all moved upstream |
| Host verification after service recovery | `56f4e3e6-5ecc-4b5e-9a58-9da458b37345` | 2,280/2,280 | 258 ms | 261 ms | 2,193 ms | 10/10 |
| Compose single and load-balanced proxy origins, 25 initial sockets at each | `20261224T051225-22a47e1d` | 2,280/2,280 | 190 ms | 197 ms | 2,105 ms | 10/10, all moved proxy origin |
| Final Compose proxy run on clean revision `e5c6c26` | `20261224T051844-c9acede1` | 2,280/2,280 | 479 ms | 488 ms | 2,076 ms | 10/10, all moved proxy origin |

Raw local reports live in `artifacts/realtime/<run ID>/` and `artifacts/verification/<run ID>/realtime/`. They contain timing and delivery IDs. The Compose verifier recomputed sample coverage, canonical ball timestamps and reconnect history from the artifacts. The first contract run found an untyped PostgreSQL `CASE` expression during prediction settlement. Casting the point values to integers restored the transaction. The earlier interrupted load attempt remains in the artifacts with its failure status.

The standalone SIM-1 check covered seeded simulator fixtures and 31 consecutive committed deliveries from sequence 346 through 376. The measured interval was 60,862 ms and the largest adjacent gap was 2,104 ms. See `artifacts/verification/20261224T051501-bee57d31/`.

## Release evidence outstanding

- AI-4 requires a configured model API key and a real provider run. [AI and worker evidence](ai.md)
- REL-1 requires an authorized public origin and same-revision public measurements.
- Wicket subscription and voice controls are implemented. Real device notification delivery and microphone input require separate device checks.
- The socket lifecycle tests use real connections for missed heartbeat and disconnect during replay. Separate per-peer fault injections cover the buffer limit and asynchronous send failure. [Backend evidence](backend.md)
- The browser suite checks keyboard access and runs Chromium at 375 px and 1440 px. Screen-reader and device findings are scoped separately. [Browser evidence](browser.md)

## Route coverage

| Wire IDs | Independent suite |
| --- | --- |
| H01–H03 and H10 authentication and authorization | [Auth contract](../../tests/contract/auth.test.ts) |
| H04–H05 and H10 committed append | [Match contract](../../tests/contract/match.test.ts) |
| H06–H09 and X01–X03 | [Prediction, chat and Ask contracts](../../tests/contract/social.test.ts) |
| W01 and shared Redis quota | [Two-listener socket contract](../../tests/contract/realtime.test.ts) and [replay race](../../tests/integration/realtime-race.test.ts) |
| X04–X05 subscription creation, renewal and revoke | [Push contract](../../tests/contract/push.test.ts). Uses a synthetic subscription and makes no push delivery. |
