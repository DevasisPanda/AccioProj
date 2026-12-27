# Krikbuzz Live

Krikbuzz Live is a real-time, mobile-first cricket match centre engineered for Indian cricket fans. It pairs a continuously simulated cricket match with durable PostgreSQL sequencing, gapless WebSocket replay, Redis-backed multi-instance fan-out, atomic over predictions, moderated fan chat, grounded AI Q&A/commentary/summaries, grounded SVG cricket visualizations, Light/Dark/System theming, offline scorecard recovery, Web Push wicket alerts, and voice-enabled match questions.

> **Engineering status:** All 13 original defects ([release review](docs/evidence/release-review.md)) and closeout items R1–R8 ([closeout review](docs/improvements/CLOSEOUT_REVIEW.md)) are fixed and locally verified in `LLM_MODE=degraded`: `88/88` unit, `19/19` integration, `18/18` contract, `25/25` Python runner, `27/27` Chromium E2E (×2 runs), `31/31` local verification gates, `LOAD-1`/`LOAD-2` across single, balanced, and two-node `scale` (`backend_identity`, `25/25`, 10/10 switches), and `100`–`1,000` client capacity sweeps all pass. Current-revision `AI-4` (prior Groq 5/5 in [docs/evidence/ai.md](docs/evidence/ai.md) is historical), physical-device (`BONUS-2`/`BONUS-3`), and public HTTPS/WSS (`REL-1`/`RUN-1`) checks remain unverified pending authorized provider, device, and hosting runs. See [FINAL_REPORT.md](docs/improvements/FINAL_REPORT.md).

## Feature Highlights

- **Always-live cricket match centre:** Continuous weighted delivery simulation (`demo`, India vs Australia, 20-over innings, 2 s nominal cadence) with monotonic per-match `seq` across innings, match cycles, and restarts.
- **Accurate cricket engine:** Pure reducer (`@krikbuzz/cricket`) handling wides, no-balls (with bat runs), byes, leg-byes, run-outs, strike rotation, bowler rotation, chase equations, terminal match results (`getMatchResult`), extras, fall of wickets, partnerships, and over totals.
- **Gapless realtime & replay:** Native WebSockets (`ws`) with `REPLAYING -> DRAINING -> LIVE` buffer-and-drain protocol, contiguous head reconciliation, non-ball recovery after Redis subscriber gaps, slow-peer protection, heartbeats, and single serialization per room broadcast.
- **Over predictions & live leaderboard:** Atomic `FOR SHARE` match-lock admission (conflicting with `appendBall`'s `FOR UPDATE` lock), unique DB constraints, 10/3/0 scoring matrix, void handling on unplayed overs, personal rank outside top 50, accuracy/streak stats, and previous-cycle standings.
- **Fan chat & safe moderation:** Shared Redis sliding-window rate limiter (5 attempts / 10 s, HTTP 429 with `Retry-After`), closed-category moderation schema rejecting contradictory model replies, safe fallback policy (422 confirmed abuse, 503 uncertain), draft preservation, and unread-aware auto-scroll.
- **Grounded AI stack:** Pluggable `gemini` / `groq` / `openrouter` / `openai` adapter with shared Redis budgets, interactive headroom reservation, circuit breaker, single transient retry with jitter, token telemetry, multilingual English/Hindi/Hinglish Ask the Match, strict scope & batting/bowling metric validation, varied commentary, deduplicated 3-highlight innings summaries, and subtle AI availability indicator.
- **Broadcast-grade responsive UI:** Light/Dark/System theme (no-flash external `/theme-init.js` under strict CSP `script-src 'self'`), live crease strip (striker, non-striker, bowler, partnership, extras), expandable scorecard (batting, bowling, extras, FoW, partnerships, innings 1/2 switcher), pure SVG cricket charts with accessible data-table equivalents, independent panel error/retry states, and landscape (`812×375`) support.
- **Progressive enhancements (bonus):** Installable offline PWA with coalesced IndexedDB public snapshots, Web Push wicket alerts with safe IPv4/IPv6 SSRF protection and DNS pinning, and English/Hindi (`en-IN` / `hi-IN`) editable voice questions with optional speech readback.

## Technology Stack

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, Vite 6, TypeScript 5.9, Tailwind CSS 4, Lucide icons, pure SVG charts, Service Worker, IndexedDB, Web Speech API |
| Backend | Node.js 22, Express 5, native WebSockets (`ws`), Zod, Argon2id (`argon2`), JWT (`jsonwebtoken`), `ioredis` |
| Worker | Node.js 22 durable job runner, `web-push`, pinned DNS HTTPS agent |
| Data | PostgreSQL 16, Drizzle ORM + forward SQL migrations, Redis 7 |
| Edge / Infra | Docker Compose (single + `scale` profile), multi-stage non-root Dockerfile (`USER node`), Nginx, GitHub Actions CI |
| QA / Tooling | Vitest, Playwright + Axe (`@axe-core/playwright`), Python 3.11 verification orchestrator (`verification.py`), ESLint 9 |

## Architecture Overview

```mermaid
flowchart LR
  Fan["React PWA & Service Worker"] -->|HTTPS / WSS| Edge["Nginx (TLS & Trusted IP)"]
  Edge --> A["API / WS Instance A"]
  Edge --> B["API / WS Instance B (scale)"]
  A -->|Transactions & Reads| DB[("PostgreSQL 16")]
  B -->|Transactions & Reads| DB
  A <-->|Pub/Sub, Quotas & AI Budget| R[("Redis 7")]
  B <-->|Pub/Sub, Quotas & AI Budget| R
  W["Background Worker"] <-->|Leased Jobs & Outbox| DB
  W <-->|Shared AI Budget| R
  A -->|Moderation & Ask| LLM["Configured LLM Provider"]
  B -->|Moderation & Ask| LLM
  W -->|Commentary & Summaries| LLM
  W -->|Wicket Alerts (Pinned DNS)| Push["Web Push Service"]
```

For all 10 architecture, sequence, and recovery Mermaid diagrams plus full defense answers, see [docs/walkthrough.md](docs/walkthrough.md).

## Database Design

Key PostgreSQL tables (migrations in `packages/db/migrations/0000_initial.sql` and `0001_operational_indexes.sql`):

| Table | Purpose & Key Constraints |
| --- | --- |
| `users` | Canonical lowercase email (unique), Argon2id `password_hash`, `role` (`fan`/`admin`). |
| `matches` | Match metadata, `last_seq` bigint, `match_cycle`, `current_innings`, `overs_limit`, `next_delivery_at`, `score_state`, `next_prediction`. |
| `rosters` | Immutable versioned 11-player rosters per team with `can_bowl` flags. |
| `balls` | Authoritative append-only deliveries, unique `(match_id, seq)`, strict legality/extras/dismissal checks, immutable `score_after` & `slot_after`, late `commentary` & `commentary_source`. |
| `predictions` | Unique `(match_id, match_cycle, user_id, innings, over_number)`, bucket checks (`0-5`/`6-10`/`11+`), score checks (`pending`/`void` vs `scored` `0|3|10`). |
| `chat_messages` | Approved messages only (trimmed 1–300 Unicode code points), indexed `(match_id, created_at DESC, id DESC)`. |
| `innings_summaries` | Unique `(match_id, match_cycle, innings)`, composite FK to closing ball, exactly 3 nonempty highlight strings. |
| `outbox` | Durable event handoff table with unique `event_key`, lease columns, pending partial index, and safe 24 h dispatched compaction. |
| `jobs` | Durable worker jobs (`commentary`, `summary`, `push`) with unique `job_key`, expiring leases, retry counts, and failed-job index. |
| `push_subscriptions` / `push_deliveries` | Account-bound Web Push endpoints (unique `(match_id, endpoint)`) and per-wicket deduplication ledger. |

Operational indexes (`0001_operational_indexes.sql`) keep worker repair scans bounded (last 500 seqs), outbox compaction fast, failed-job inspection indexed, and innings queries fast as history grows. Run `reconcileMatchState(pool, matchId)` from `packages/db/src/reconcile.ts` after a database restore to confirm contiguous `1..last_seq` history before reopening writes.

## Local Installation & Startup

Prerequisites: Node.js 22+, npm 10+, Python 3.11+, and Docker Desktop (for PostgreSQL, Redis, and Compose stacks).

### 1. Configure environment

For a fresh checkout, copy `.env.example` into `.env` and replace placeholder secrets privately. Never commit `.env`.

| Variable | Default / Example | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` (`production` requires HTTPS, Redis, and `LLM_MODE=real`). |
| `PORT` | `3000` | Internal HTTP/WS listener port. |
| `INSTANCE_ID` | `local` | Diagnostic instance identifier (`api-a`, `api-b`, `worker`). |
| `PUBLIC_ORIGIN` | `http://localhost:8080` | Exact allowed origin for HTTP/WS policy. |
| `DATABASE_URL` | `postgresql://...` | Primary PostgreSQL URL. |
| `TEST_DATABASE_URL` | `postgresql://..._test` | Isolated test database (must differ from `DATABASE_URL` outside `NODE_ENV=test`). |
| `REDIS_ENABLED` | `true` | Shared Redis toggle (`false` only allowed in single-node non-scale dev). |
| `REDIS_URL` | `redis://127.0.0.1:16379` | Redis connection URL. |
| `SCALE_MODE` | `false` | When `true`, enforces `REDIS_ENABLED=true` and verifies Redis `PING` + `PSUBSCRIBE` before listening. |
| `TRUST_PROXY` | `false` | Express `trust proxy` (`1` behind single Nginx proxy in Compose). |
| `EXPOSE_INSTANCE_ID` | `false` | Opt-in `X-Krikbuzz-Instance` header for proving two-node load-balancer distribution. |
| `JWT_SECRET` | 32+ random chars | HS256 signing secret (rejects placeholders/low entropy). |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | required for seed | Seeded administrator credentials (never promoted over an existing fan account). |
| `ENABLE_SIMULATOR` | `true` | Enables automatic ball generation loop. |
| `BALL_INTERVAL_MS` | `2000` | Delivery target interval (validated `< 3000` ms). |
| `LLM_MODE` | `degraded` | `real`, `degraded`, or `test`. |
| `LLM_PROVIDER` | empty | `gemini`, `groq`, `openrouter`, or `openai`. |
| `LLM_MODEL` / `LLM_API_KEY` | empty | Server-side provider model ID and API key. |
| `AI_DAILY_BUDGET` / `AI_MINUTE_BUDGET` | `5000` / `60` | Shared provider call budgets with reserved interactive headroom. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | empty | Optional Web Push VAPID credentials. |
| `PUSH_ALLOWED_HOSTS` | FCM / Mozilla / Apple | Exact allowed HTTPS push-service hostnames. |

### 2. Single-node Docker stack

```sh
docker compose up --build -d
```

Open `http://127.0.0.1:8080`. Migrations, demo seeding, simulation, worker, Redis, and PostgreSQL start automatically.

### 3. Two-instance load-balanced Docker stack

```sh
docker compose --profile scale up --build -d
```

Open `http://127.0.0.1:8081` (Nginx balancing `api` and `api-b` with `SCALE_MODE=true` and shared Redis). To prove real upstream switching during load verification, set `EXPOSE_INSTANCE_ID=true` when launching the local scale profile.

### 4. Host development mode

```sh
docker compose up -d db redis
npm ci
npm run build
npm run dev
# Optional in another terminal for frontend hot reload:
npm run web
```

## Required API & WebSocket Contract

All evaluator-required endpoints remain strictly backward-compatible:

| Method & Path | Access | Response / Rules |
| --- | --- | --- |
| `GET /api/health` | Public | `200 {"status":"ok"}` (`503 {"status":"unavailable"}` on DB error). |
| `POST /api/auth/signup` | Public | `201 {token, user}` (`role` always `fan`; duplicate `409`). |
| `POST /api/auth/login` | Public | `200 {token, user}` (uniform `401` on invalid credentials; shared auth rate limit). |
| `GET /api/matches` | Public | `200 Match[]` including live `demo`. |
| `GET /api/matches/:id/balls?since=SEQ` | Public | `200 {"balls":[...]}` — complete contiguous ascending suffix through captured head (streamed under backpressure with integrity check). |
| `POST /api/matches/:id/predictions` | Bearer | `201 {prediction}` — buckets `0-5`, `6-10`, `11+`; `409` when locked or duplicate. |
| `GET /api/matches/:id/leaderboard` | Public | `200 Leader[]` (top 50; additive `?cycle=N` supported). |
| `POST /api/matches/:id/chat` | Bearer | `201 {message}` — max 5/10 s (`429` + `Retry-After`), abuse `422`, uncertain `503`. |
| `POST /api/matches/:id/ask` | Public | `200 {"answer":"..."}` — grounded answer or refusal. |
| `POST /api/matches/:id/simulate` | Admin Bearer | `200 {ball, scoreboard}` (`401` unauthenticated, `403` fan). |
| `WS /ws?matchId=demo&since=SEQ` | Public | Ordered JSON frames (`ball`, `commentary`, `leaderboard`, `chat`, `innings_summary`, `synced`). |

### Additive Endpoints

- `GET /api/matches/:id/balls/page?before=SEQ&limit=50` — Bounded keyset pagination for UI "Load older".
- `GET /api/matches/:id/leaderboard/me?cycle=N` (Bearer) — Personal rank (including `#51+`), accuracy %, streak, hit/miss breakdown.
- `GET /api/matches/:id/chat?limit=50` — Chronological approved chat history.
- `GET /api/matches/:id/predictions/me` (Bearer) — Caller's prediction history across adjacent cycles.
- `GET /api/matches/:id/summaries?cycle=N` — Persisted innings summaries and 3 grounded highlights.
- `GET /api/ai/status` — Public AI availability (`available` / `limited` / `unavailable`, zero secrets).
- `GET /api/ops/status` — Sanitized aggregate DB/Redis/hub/relay/outbox/worker/AI metrics (no secrets or user data).
- `GET /api/push/key`, `GET /api/push/status` (Bearer), `POST /api/push/subscribe` (Bearer), `DELETE /api/push/subscribe` (Bearer).

## Cricket & Prediction Rules

- **Deliveries:** 6 legal deliveries per over; wides and no-balls are illegal for overs. Byes/leg-byes do not charge the bowler. Strike swaps on odd physical runs and at end of continuing over. At least 5 bowlers rotate for 20 overs.
- **Terminal Results:** Single `getMatchResult(score, oversLimit)` helper computes chasing win by wickets, defending win by runs, tie, all-out loss, winning wide, and final-ball win. Live chase text (`Need X from Y balls`, `RRR`) is never rendered after completion.
- **Predictions:** Exact match = `10` pts, adjacent bucket = `3` pts, opposite bucket = `0` pts. First recorded delivery (even illegal) locks the over. Partial started overs settle at innings end; unstarted overs are void.

## AI Grounding, Moderation & Cost Controls

- **Grounding:** Every Ask query builds a repeatable-read snapshot fact sheet (`packages/ai/src/facts.ts`), strictly validates teams, players, innings, bowled overs, and batting-vs-bowling metrics (`packages/ai/src/ask.ts`), and refuses unsupported/ambiguous/future/injection requests with HTTP 200. All numbers are server-rendered — model-authored digits never reach users.
- **Moderation:** Closed `ALLOWED_CATEGORIES` / `BLOCKED_CATEGORIES` schema rejects contradictory pairs (e.g. `{allowed: true, category: "threat"}`) and arbitrary text. Obvious abuse blocks deterministically (422); uncertain classification during fallback/outage fails closed (503).
- **Budgets & Resilience:** `packages/ai/src/budget.ts` enforces daily/minute budgets (Redis-backed across API and worker when Redis is enabled), reserves headroom for interactive moderation, opens a circuit breaker after 5 consecutive failures (30 s cooldown + single half-open probe), bounds retries (max 1 transient retry with jitter), and records sanitized token/fallback/timeout metrics. See [docs/ai-setup.md](docs/ai-setup.md).

## Bonus Features

- **Offline PWA (`BONUS-1`):** Service worker precaches only static shell assets (including `/theme-init.js`, never `/api/*` or tokens). Public score and cursor persist atomically in IndexedDB with coalesced writes (400 ms debounce / 2 s maxWait + flush on hide/unload) and display last-sync age offline.
- **Wicket Alerts (`BONUS-2`):** Separate IPv4/IPv6 `BlockList` SSRF checks + IPv4-mapped IPv6 inspection + DNS pinning; transient DNS/network errors retry within the 60 s freshness window (per-send check) without revoking subscriptions; only `404`/`410`/permanent endpoint errors revoke. Notifications deduplicate by committed `matchId`/`seq` tag and never fire for replay.
- **Voice Ask (`BONUS-3`):** Feature-detected Web Speech recognition with `en-IN` / `hi-IN` language selector, editable transcript (never auto-submitted), cancellation safety on stop/tab change/hide, optional speech synthesis readback with stop control, and full text fallback when unsupported or denied.

## Testing & Verification

```sh
# Static checks, unit tests, runner self-tests, and production build (no Docker required)
npm run check
npm run test:unit
npm run test:runner
npm run build
npx playwright test tests/e2e/regressions.spec.ts

# Full database-backed suites (requires PostgreSQL + Redis via Docker Compose)
npm run test:integration
npm run test:contract
npm run test:e2e

# Verification runner catalogue & realtime benchmarks
python verification.py --list
npm run test:realtime
python verification.py --profile local --gate LOAD-1 --gate LOAD-2 --base-url http://127.0.0.1:8081 --timeout 200

# Optional staged local capacity test (100 | 250 | 500 | 1000)
npx tsx tests/realtime/capacity.ts --clients 100 --window 20s --url http://127.0.0.1:8080

# Real AI provider suite (requires authorized LLM_MODE=real credentials)
npm run test:providers
```

### Measured Results

| Suite / Benchmark | Result | Scope |
| --- | --- | --- |
| `npm run check` (`tsc` + `eslint`) | **Pass** (0 errors) | Post R1–R8 |
| `npm run build` | **Pass** (`399.47 kB` JS / `116.69 kB` gzip, `48.00 kB` CSS, `sw.js` `2.35 kB`) | Post R1–R8 |
| `npm run test:runner` | **25/25 pass** (`unbound_test_files: []`) | Post R1–R8 |
| `npm run test:unit` | **88/88 pass** (8 files) | Post R1–R8 |
| `npm run test:integration` | **19/19 pass** (7 files, real PG 16 + Redis 7, `0` leaked rows) | Post R1–R8 |
| `npm run test:contract` | **18/18 pass** (5 files, incl. `/scorecard`, R3/R7 Ask, WS 101 ID) | Post R1–R8 |
| `npm run test:e2e` | **27/27 pass × 2 runs** (1.0 m / 57.0 s) | Post R1–R8 |
| Local verification gates | **31/31 pass** (`SIM-1` max gap 2,152 ms) | Post R1–R8 (`LLM_MODE=degraded`) |
| 50-client `LOAD-1` / `LOAD-2` (`18080` single / `18081` balanced / `18301`+`18302` scale) | **All pass**: `2,280/2,280`, `0/0` missing/dup, scale `backend_identity` `25/25` & 10/10 switches, p99 `77` / `134` / `63 ms`, max `80` / `135` / `78 ms` | Isolated QA Compose (`kbcheck-e3556c3`) |
| Capacity sweep (`18081`, 20 s) | `100`–`1,000` clients **all pass** (0 errors/missing/dup/ooo; 1,000 clients p99 `338 ms`, max `368 ms`) | Isolated QA Compose (`kbcheck-e3556c3`) |

## Deployment Readiness

- Multi-stage `infra/server.Dockerfile` runs as non-root `USER node` with only runtime files, `apps/web/dist`, and migrations (excluding tests/docs/artifacts). Note: `tsx` remains in runtime image until `@krikbuzz/*` workspace packages publish compiled JS.
- Nginx configs (`infra/nginx/single.conf`, `infra/nginx/scale.conf`) disable `server_tokens`, enforce `64k` body limits, preserve upstream keepalive, disable buffering for WS, and forward `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host`.
- Production hosting requires always-on Node.js (no sleep-to-zero), managed PostgreSQL 16 + Redis 7, HTTPS/WSS termination, configured `LLM_MODE=real` provider key, VAPID keys for push, and backup/restore drills.

## Known Limitations & External Blockers

- **AI-4 (current revision):** Prior Groq `qwen/qwen3.8-27b` 5/5 result in [docs/evidence/ai.md](docs/evidence/ai.md) is **historical** and was not renewed during the local `LLM_MODE=degraded` closeout pass.
- **BONUS-2 / BONUS-3 (physical devices):** Live phone Web Push delivery and real microphone/speech readback require supported physical devices.
- **REL-1 / RUN-1 (public link):** Authorized HTTPS/WSS deployment URL required for public verification.
- **100,000-fan capacity:** Discussed analytically with measured payload sizes in [docs/walkthrough.md](docs/walkthrough.md); not claimed without distributed load testing.

## Test Logins & Access

- **Public read & Ask:** Unauthenticated visitors can view the live scoreboard, commentary feed, expanded scorecard, charts, leaderboard, chat history, innings summaries, and **Ask the Match** immediately.
- **Fan account:** Use **Log in → Sign up** in the app to register any synthetic fan email (`password` ≥ 8 characters). Signups always receive the `fan` role (self-elevation is blocked server-side).
- **Admin account:** No admin password is hardcoded or committed. Local and hosted deployments seed one `admin` account from the private `ADMIN_EMAIL` and `ADMIN_PASSWORD` (≥ 12 non-placeholder characters) environment variables.

## AI Usage Log

- **Runtime AI integration:** Pluggable adapter (`packages/ai/src/provider.ts`) supporting Gemini, Groq, OpenRouter, and OpenAI; benchmarked and tested against **Groq `qwen/qwen3.8-27b`** (`100 RPD / 8,000 TPM` free-tier account, compact prompts reducing 20-over summary inputs from `2,184` → `304` tokens, `-86.1%`). Full sanitized latency, token telemetry, circuit-breaker, and 429 pacing logs live in [docs/evidence/ai.md](docs/evidence/ai.md).
- **Development workflow:** Implementation, audit scripts, verification docs, and UI polish were built with AI-assisted coding and verified via TypeScript, ESLint, Vitest (unit/PG/Redis/contract), Python runner checks, Playwright + Axe E2E, `sloplint`, and GitHub Actions CI (`986836c` green). Every architectural decision, API contract, and SQL constraint is documented in [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/walkthrough.md](docs/walkthrough.md).

## Troubleshooting

- **Scale startup exits immediately:** Confirm `REDIS_ENABLED=true` and `REDIS_URL` is reachable (`SCALE_MODE=true` fails fast when Redis `PING` fails).
- **Rate limit returns 429 during tests:** Chat enforces 5 attempts/10 s per user across matches; use distinct test accounts or wait for `Retry-After`.
- **Service worker serves old assets after local rebuild:** Hard-reload (`Ctrl+Shift+R`) or unregister the worker in DevTools Application tab; each build versions `krikbuzz-shell-*` automatically.
- **Ask returns "Limited AI" badge:** Normal when `LLM_MODE=degraded` (deterministic grounded fallback). See [docs/ai-setup.md](docs/ai-setup.md) to enable a real provider.

## Future Improvements

- Publish compiled ESM outputs for `@krikbuzz/*` to drop `tsx` from the runtime Docker image.
- Run distributed multi-region load tests and evaluate partitioned log / recent-frame Redis caching for 100k+ fan-out.
- Add per-team / quiet-hours wicket notification preferences and live `AI-4` provider trace dashboarding.
- Complete native screen-reader (VoiceOver / TalkBack) manual sessions on physical iOS/Android devices.
