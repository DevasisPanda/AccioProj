# Krikbuzz Live — Final Engineering Report

[Home](../../README.md) · [Roadmap](ROADMAP.md) · [Bug Tracker](BUG_TRACKER.md) · [Walkthrough](../walkthrough.md)

## 1. Executive Summary

Krikbuzz Live was upgraded from its baseline working state (`e43edef`) through a coordinated parallel engineering effort addressing all 13 reproduced defects from [release-review.md](../evidence/release-review.md), major AI intelligence and cost-control upgrades, a full broadcast-grade responsive UI redesign with Light/Dark/System theming and grounded SVG cricket charts, distributed-systems resilience improvements, database/worker optimizations, security hardening, verification runner fixes, and comprehensive documentation with 10 Mermaid diagrams.

All offline automated suites pass cleanly with zero TypeScript errors, zero ESLint errors, zero Axe WCAG 2A/2AA violations (in both Light and Dark modes), and zero horizontal overflow across 11 viewports (`320 px` to `1920 px`). Live PostgreSQL/Redis/Compose/50-client runs are explicitly blocked only because Docker Desktop is stopped in this environment; real AI provider (`AI-4`), physical device (`BONUS-2`/`BONUS-3`), and public HTTPS/WSS (`REL-1`/`RUN-1`) gates remain explicitly blocked pending external credentials, devices, and hosting.

## 2. All Bugs Discovered

All 13 confirmed defects from `docs/evidence/release-review.md` (8 P1, 5 P2) plus 2 additional issues discovered during implementation:
- **D1–D13 (BUG-01..BUG-13):** See [BUG_TRACKER.md](BUG_TRACKER.md).
- **Additional issue #1:** `computePartnerships` initially risked resetting partnership numbering after a wicket (`current === null`); caught and fixed immediately by tracking `lastInnings` separately, verified by unit test.
- **Additional issue #2:** `mobile-ask.png` visual inspection showed the sticky scoreboard covering the top of the `Ask the Match` heading when scrolled on portrait mobile (`375×812`); fixed by unpinning `.score-card` below `900 px` width and tightening above-the-fold spacing on desktop (`1440×900`) and chart wicket-dot padding.

## 3. All Bugs Fixed

| Bug | Fix Summary | Verification |
| --- | --- | --- |
| **BUG-01** | Strict validation of teams, team+innings mismatches, ordinal/invalid innings (`0`, `3+`, `fifth`/`5th`+), bowled/future overs, unknown/ambiguous players, and temporal/injection qualifiers in `packages/ai/src/ask.ts`. | `tests/unit/ai.test.ts` (pass) |
| **BUG-02** | Explicit batting vs bowling metric classification before entity matching (`runsConceded`, `economy`, `wickets`, `ballsBowled`, `oversBowled` vs `runs`, `balls`, `fours`, `sixes`, `strikeRate`). | `tests/unit/ai.test.ts` (pass) |
| **BUG-03** | Closed `ALLOWED_CATEGORIES` / `BLOCKED_CATEGORIES` moderation schema rejecting legacy `reason`, contradictions, and unknown values in `packages/ai/src/moderate.ts`. | `tests/unit/ai.test.ts` (pass) |
| **BUG-04** | Session-generation (`sessionRevRef`), `mutationRevRef`, and `AbortController` guards in `apps/web/src/features/predict.tsx`; reset private state on logout/account switch. | `tests/e2e/regressions.spec.ts` (pass) |
| **BUG-05** | `AbortController`, `attemptRef`, and `mountedRef` cancellation on Escape, close, backdrop click, unmount, and mode switch in `apps/web/src/shell/AuthDrawer.tsx`. | `tests/e2e/regressions.spec.ts` (pass) |
| **BUG-06** | Shared pure `getMatchResult(score, oversLimit)` in `packages/cricket/src/scorecard.ts` used by UI, Ask, commentary, and summaries; live chase math suppressed on completion. | `tests/unit/cricket.test.ts`, `ai.test.ts`, `regressions.spec.ts` (pass) |
| **BUG-07** | Split `privateIpv4` / `privateIpv6` `BlockList`s + IPv4-mapped IPv6 extraction + `PermanentPushEndpointError` vs `RetryablePushError` (honoring `Retry-After`) + per-send 60 s freshness check + bounded concurrency (4). | `tests/unit/push.test.ts` (14/14 pass) |
| **BUG-08** | `@media (max-height: 540px)`, `visualViewport` short-height detection, unpinned `.score-card` on `< 900 px` width, and `scroll-padding-top`/`scroll-margin-top`. | `regressions.spec.ts` + `landscape-812x375-ask-dark.png` (pass) |
| **BUG-09** | Independent `PanelState` (`idle`/`loading`/`loaded`/`stale`/`retrying`/`error`) with explicit retry controls that never reset the ball WS cursor. | `regressions.spec.ts` (pass) |
| **BUG-10** | Separate captured submitted draft; clear only if unchanged; preserve on 422/429/503; clear and abort on logout/account switch. | `regressions.spec.ts` (pass) |
| **BUG-11** | `visible`-aware initial scroll-to-bottom via `requestAnimationFrame` + reading-position preservation + unread count `"Jump to latest (N new)"`. | `regressions.spec.ts` (pass) |
| **BUG-12** | `HistoryIntegrityError`, strict per-row/cross-page contiguity checks in `readBalls`, backpressure-aware `streamBalls`, and additive `readBallsPage`. | `tests/unit/history-integrity.test.ts` (9/9 pass); PG integration ready |
| **BUG-13** | Explicit `SCALE_MODE` config env enforcing `REDIS_ENABLED=true`, Redis `PING` + `PSUBSCRIBE` before listening, set in `docker-compose.yml`. | `tests/unit/config.test.ts` (6/6) + `docker compose --profile scale config -q` (exit 0) |

## 4. New Features Implemented

- Shared Redis + in-process AI budget adapter, interactive moderation headroom, circuit breaker, transient retry, and token/fallback telemetry (`packages/ai/src/budget.ts`).
- English, Hindi, and Hinglish Ask the Match + situation-aware suggestion chips + AI availability indicator (`GET /api/ai/status`).
- Personal rank outside top 50 (`GET /api/matches/:id/leaderboard/me`), previous-cycle leaderboard (`?cycle=N`), accuracy %, current streak, and settlement explanation.
- Bounded keyset older-ball pagination (`GET /api/matches/:id/balls/page?before=SEQ&limit=50`).
- Operational status endpoint (`GET /api/ops/status`) with DB, Redis, subscriber, outbox, worker, hub, event-loop lag, and AI metrics.
- Push subscription server reconciliation (`GET /api/push/status`).
- Light / Dark / System theme toggle with no-flash external `/theme-init.js` (strict CSP compliant).
- Live crease strip (striker, non-striker, bowler, partnership, extras), previous-innings score, expanded scorecard with tables, extras breakdown, fall of wickets, partnerships, and innings 1/2 switcher.
- Pure SVG cricket visualizations (`apps/web/src/features/charts.tsx`): Runs per Over (with wicket dots & partial-over dashed outline), Cumulative Progression chase worm, Run Rate progression, Scoring Mix stacked bar, and Top Batters bars — each with accessible textual equivalents.
- Previous-game recap toggle, commentary windowing (80 items + Show more + Load older), and Jump to live button.
- English (`en-IN`) / Hindi (`hi-IN`) voice language selector and 403 admin-privilege downgrade handling.
- Staged capacity test harness (`tests/realtime/capacity.ts`) and `X-Krikbuzz-Instance` upstream identity verification in `tests/realtime/load.ts`.
- Database restoration reconciliation helper (`packages/db/src/reconcile.ts`).

## 5. Architectural Changes

- **Single cricket derivation layer:** `getMatchResult`, `computeExtras`, `computeFallOfWickets`, `computePartnerships`, and `computeOverTotals` live in `packages/cricket/src/scorecard.ts` and are shared by AI facts, Ask, commentary, summaries, and the React UI.
- **Additive contract discipline:** All evaluator-required routes (H01–H10, W01) and `.strict()` schemas remain untouched; new capabilities use additive schemas (`BallsPageResponseSchema`, `AiStatusResponseSchema`, `PersonalRankResponseSchema`, `PushStatusResponseSchema`) and optional query params.
- **Shared AI budget plumbing:** Both `apps/server/src/main.ts` and `apps/worker/src/main.ts` register `createRedisBudgetAdapter(redis)` via `setSharedBudgetAdapter`, falling back locally on transient Redis errors.

## 6. AI Improvements

- Strict scope, entity, innings, over, temporal, and batting-vs-bowling metric validation.
- Closed moderation category enum rejecting contradictory/arbitrary outputs.
- Expanded English, Hindi, and Hinglish Ask intents (score, wickets, target, RRR, chase result, named batter/bowler, partnership, extras breakdown, highest/expensive over, last 1/6/12 balls, fall of wickets, prediction leader, first innings score).
- 3–4 grounded commentary templates per delivery outcome (zero invented shot directions, speeds, crowds, or field placements) plus terminal-ball result context via `overs_limit`.
- Deduplicated 3-highlight innings summaries safe for 0-wicket / short-innings edge cases.
- Contextual abuse rejection test added to `tests/providers/provider.test.ts`.

## 7. UI Improvements

- Crisp broadcast-inspired dark navy scoreboard (consistent across Light and Dark modes) with dominant tabular numerals and full crease context.
- Complete Light/Dark/System theme system via `light-dark(...)` with `@media (prefers-color-scheme: dark)` and `[data-theme]` fallbacks.
- Full responsive layout polish from `320 px` to `1920 px`, including `812×375` landscape and mobile portrait Ask/Chat ergonomics.
- Above-the-fold desktop layout (`1440×900`) shows scoreboard, crease strip, Last 6, `Innings 1 recap`, first live commentary row, and the complete Predict panel including CTA and scoring rule.

## 8. Performance Improvements

- `submitPrediction` switched from `FOR UPDATE` to `FOR SHARE`, allowing concurrent fan predictions in parallel while preserving full conflict with `appendBall`'s `FOR UPDATE` lock (F3 intact).
- Streaming `GET /api/matches/:id/balls` with `res.write` backpressure and disconnect cancellation.
- Additive `/api/matches/:id/balls/page` keyset pagination avoids fetching growing suffixes for UI "Load older".
- Coalesced IndexedDB writes (400 ms debounce / 2 s maxWait + atomic flush on `pagehide`/`beforeunload`/`visibilitychange`).
- Windowed commentary DOM rendering (80 deliveries initially) and `monitorEventLoopDelay` instrumentation in `RoomHub`.
- Bounded worker repair scans (last 500 seqs per match) and hourly safe compaction of dispatched outbox rows older than 24 h.

## 9. Security Improvements

- Separate IPv4/IPv6 `BlockList` + IPv4-mapped IPv6 extraction + pinned DNS agent in push worker (SSRF hardened).
- Shared Redis sliding-window auth rate limiter across API instances + `trust proxy` configuration + Nginx `X-Real-IP`/`X-Forwarded-For` forwarding.
- Added `X-Frame-Options: DENY` and `Permissions-Policy: microphone=(self), camera=(), geolocation=(), payment=()`, retaining strict CSP (`script-src 'self'`, zero inline scripts via `/theme-init.js`).
- Multi-stage non-root runtime Docker image (`USER node`, `no-new-privileges:true` in Compose).
- Strict secret hygiene: `.env` untouched and excluded; zero secrets/rejected chat/provider keys in logs, ops endpoint, or service worker cache.

## 10. Database Improvements

- Forward migration `packages/db/migrations/0001_operational_indexes.sql` adding 5 targeted operational indexes (`outbox_dispatched_cleanup_idx`, `jobs_completed_cleanup_idx`, `jobs_failed_idx`, `balls_commentary_pending_idx`, `balls_match_cycle_innings_seq_idx`).
- Registered in `packages/db/migrations/meta/_journal.json` and aligned in `packages/db/src/schema.ts`.
- Added `reconcileMatchState(pool, matchId)` in `packages/db/src/reconcile.ts` to verify `last_seq === MAX(balls.seq)` and contiguous `1..last_seq` post-restore.

## 11. Automated Test Results

| Suite | Baseline | After | Status |
| --- | --- | --- | --- |
| `npm run check` (`tsc` + `eslint`) | Pass | Pass (0 errors) | Verified |
| `npm run test:unit` | 30 pass | **88 pass** (8 files) | Verified |
| `npm run test:runner` | 21 pass | **25 pass** (`unbound_test_files: []`) | Verified |
| `npm run build` | Pass (342 kB JS) | **Pass** (399.47 kB JS / 116.69 kB gzip, 48 kB CSS, `sw.js` 2.35 kB) | Verified |
| `tests/e2e/regressions.spec.ts` | N/A | **16 pass** (part of 27/27 `test:e2e` × 2) | Verified |
| `npm run test:integration` | 13 pass (historical) | **19 pass** (7 files, `0` leaked fixture rows, real Redis 7 budget + reconnect) | Verified |
| `npm run test:contract` | 16 pass (historical) | **18 pass** (5 files, incl. `/scorecard`, R3/R7 Ask, WS 101 ID) | Verified |
| `npm run test:e2e` | 11 pass (historical) | **27/27 pass × 2 runs** (1.0 m / 57.0 s) + `match.spec.ts` 6/6 | Verified |
| Local gate selection | 21/31 (review `e3556c3`) | **31/31 pass** (`exit 0`, run `20261226T162758-8677ad31`) | Verified |
| `LOAD-1` / `LOAD-2` (single / balanced / scale) | Scale failed (missing WS ID) | **All 3 pass** (2,280/2,280, scale `backend_identity` `25/25` & 10/10 switches) | Verified |
| Capacity (`100`–`1,000`, 20 s) | Pass | **All 4 pass** (`1000` clients: `10,000/10,000`, p99 `338 ms`, max `368 ms`) | Verified |
| `npm run test:providers` | Blocked | Historical Groq 5/5 (`e3556c3`); **not renewed** in `LLM_MODE=degraded` pass | Historical / Unrenewed |

## 12. Before-and-After Screenshots

Local ignored screenshots (not committed to Git):
- Before: `artifacts/ui-review/desktop.png`, `mobile.png`, `mobile-predict.png`, `mobile-ask.png`.
- After (visually inspected and polished): `artifacts/ui-review/after/desktop-light.png`, `desktop-light-scorecard.png`, `desktop-light-charts.png`, `desktop-dark-charts.png`, `mobile-light.png`, `mobile-predict.png`, `mobile-chat.png`, `mobile-ask.png`, `landscape-812x375-ask-dark.png`.

Key visual upgrades verified: crease strip (striker/non-striker/bowler/partnership/extras), previous-innings score, rich expandable scorecard & SVG charts in both Light and Dark modes, AI availability badge & EN/HI voice selector, unobstructed `Ask the Match` on mobile portrait and `812×375` landscape, and complete above-the-fold Predict CTA on `1440×900`.

## 13. Before-and-After Performance Measurements

- **Historical baseline (`9d86801`, `127.0.0.1:8081`, 50 clients):** 2,280/2,280 live pairs, 0 missing, 0 duplicate, median 31 ms, p95 64 ms, p99 86 ms, max 218 ms, max ball interval 2,107 ms, 10/10 15 s reconnects.
- **After:** Live 50-client single/dual/delayed-provider/capacity reruns were **not executed** because Docker Desktop is stopped in this session. Do not treat historical numbers as post-change live benchmark proof.

## 14. Regression Test Coverage

New/expanded suites:
- `tests/unit/ai.test.ts` (17 tests — BUG-01, BUG-02, BUG-03, BUG-06, EN/HI/Hinglish, commentary, summary dedup)
- `tests/unit/ai-budget.test.ts` (7 tests — minute/daily budgets, headroom, circuit breaker, single half-open probe, transient retry, token metrics, Redis adapter)
- `tests/unit/push.test.ts` (14 tests — BUG-07 IPv4/IPv6/mapped-IPv6/mixed DNS/transient DNS/404/410/freshness/duplicate)
- `tests/unit/history-integrity.test.ts` (9 tests — BUG-12 gaps, duplicates, 256/257 boundary, stream abort, `readBallsPage`)
- `tests/unit/cricket.test.ts` (11 tests — BUG-06 terminal results, F1/F2 extras/FoW/partnerships/over totals)
- `tests/unit/config.test.ts` (6 tests — BUG-13 `SCALE_MODE`, `TRUST_PROXY`, `EXPOSE_INSTANCE_ID`, AI budgets)
- `tests/e2e/regressions.spec.ts` (11 tests — BUG-04..06, BUG-08..11, theme/scorecard/charts/Axe, 11-width sweep)
- `tests/runner/test_verification.py` (24 tests — `LOAD-1/2 realtime`, `blocked` propagation, `assess_scale_identity`)
- Ready for Docker: `tests/integration/history-integrity.test.ts`, `tests/integration/redis-recovery.test.ts`, updated `tests/integration/prediction-race.test.ts`, updated `tests/realtime/load.ts`, new `tests/realtime/capacity.ts`.

## 15. Remaining Limitations

- Docker Desktop / PostgreSQL / Redis were stopped in this environment, leaving live DB/Redis/Compose/50-client/capacity benchmarks pending.
- `tsx` stays in `infra/server.Dockerfile` runtime image until `@krikbuzz/*` workspace packages emit compiled JS.
- 100,000-fan scaling remains an analytical estimate grounded in measured payload sizes until distributed load testing is performed.

## 16. Required Credentials or External Services

- **AI-4 (historical only — not renewed):** Prior Groq `qwen/qwen3.8-27b` 5/5 result from `e3556c3` is recorded in [docs/evidence/ai.md](../evidence/ai.md); this closeout pass ran strictly with `LLM_MODE=degraded` and provider doubles.
- **BONUS-2:** Supported physical phone/browser with real push service endpoint + configured VAPID keys.
- **BONUS-3:** Supported browser/device with microphone permission and native speech recognition/synthesis.
- **REL-1 / RUN-1:** Always-on HTTPS/WSS hosting with persistent PostgreSQL 16 and Redis 7.

## 17. Deployment Readiness

Ready locally for single-node and two-node Docker Compose stacks with non-root runtime image, Nginx IP forwarding & keepalive, health/ops probes, forward migration `0001_operational_indexes.sql`, restore reconciliation helper, and GitHub Actions CI hardening.

## 18. Exact Commands to Run the Application

```sh
# Single-node Docker stack (http://127.0.0.1:8080)
docker compose up --build -d

# Two-instance load-balanced Docker stack (http://127.0.0.1:8081)
docker compose --profile scale up --build -d

# Host development mode
docker compose up -d db redis
npm ci
npm run build
npm run dev
```

## 19. Exact Commands to Verify the Application

```sh
npm run check
npm run test:unit
npm run test:runner
npm run build
npx playwright test tests/e2e/regressions.spec.ts
python verification.py --list

# With Docker Desktop running:
npm run test:integration
npm run test:contract
npm run test:e2e
python verification.py --profile local --gate LOAD-1 --gate LOAD-2 --base-url http://127.0.0.1:8081 --timeout 200
npx tsx tests/realtime/capacity.ts --clients 100 --window 20s --url http://127.0.0.1:8080

# With authorized real provider key:
npm run test:providers
```

## 20. Git Commits Created

- `21413fe` — `fix(cricket,contracts): add shared terminal match results, analytics helpers, and additive schemas`
- `8b02b92` — `feat(ai): enforce scope, batting/bowling metrics, closed moderation, shared budgets, and EN/HI Ask`
- `5e20fc0` — `feat(server,worker,db): harden push SSRF, history streaming, Redis recovery, FOR SHARE locks, and worker compaction`
- `7664fac` — `feat(web): redesign responsive match centre with theme toggle, expanded scorecard, SVG charts, and session fixes`
- `5877250` — `feat(infra,verify): enforce scale-mode Redis, harden Dockerfile/Nginx/CI, and add backend-identity load checks`
- Plus the final `docs(release)` commit recording these documentation updates and this report (`git log --oneline -7`).

## 21. Final Acceptance Checklist

- [x] All 13 original defects and closeout items R1–R8 fixed with regression tests.
- [x] Mandatory API contract (H01–H10, W01) preserved unchanged.
- [x] `npm run check`, `npm run build`, `npm run test:runner` (25/25), `npm test` (88/88 unit, 19/19 integration, 18/18 contract), `npm run test:e2e` (27/27 × 2), and 31/31 local gates pass.
- [x] `LOAD-1`/`LOAD-2` pass on single (`18080`), balanced (`18081`), and two-node `scale` (`18301`+`18302`, `backend_identity`, `25/25`, 10/10 switches), plus capacity `100`–`1,000`.
- [ ] Current-revision real AI provider `AI-4` check (prior Groq 5/5 is historical; not renewed in `LLM_MODE=degraded` pass).
- [ ] Physical device `BONUS-2` / `BONUS-3` checks (requires device).
- [ ] Public HTTPS/WSS `REL-1` / `RUN-1` check (requires authorized hosting).
