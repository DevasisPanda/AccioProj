# Krikbuzz Live — Execution Status

[Roadmap](ROADMAP.md) · [Bug Tracker](BUG_TRACKER.md) · [Closeout Review](CLOSEOUT_REVIEW.md) · [Final Report](FINAL_REPORT.md)

Last updated: 2026-12-26 (R1–R8 closeout fixes implemented and locally verified in degraded mode).

## Environment & Tooling

- OS: Windows (PowerShell 5.1)
- Node: `v22.15.1` / npm: `11.15.0` / Python: `3.11.4`
- Reviewed closeout base: `e3556c3`
- Isolated QA stack: Compose project `kbcheck-e3556c3` (PostgreSQL 16 on `127.0.0.1:55429`, Redis 7 on `127.0.0.1:17479`, single proxy `18080`, balanced proxy `18081`, direct APIs `18301`/`18302`, `LLM_MODE=degraded`, `EXPOSE_INSTANCE_ID=true`). User's saved `.env` and `krikbuzz-*` containers were left untouched.

## Verification Results (Post R1–R8, `LLM_MODE=degraded`)

| Command | Result | Details |
| --- | --- | --- |
| Unbound test check (`verification.unbound_test_files`) | **Pass** | `[]` — all 6 previously unbound test files are bound to runnable gates |
| `npm run check` | **Pass** | `tsc -p tsconfig.json --noEmit && eslint .` exited 0 |
| `npm run build` | **Pass** | `dist/index.html` 0.80 kB, `dist/sw.js` 2.35 kB, CSS 48.00 kB (10.27 kB gzip), JS 399.47 kB (116.69 kB gzip) |
| `npm run test:runner` | **Pass** | **25/25** Python runner tests passed (1.957 s) |
| `npm run test:unit` | **Pass** | 8 files, **88/88** passed (up from 73) |
| `npm run test:integration` | **Pass** | 7 files, **19/19** passed (twice during R1 verification + inside `npm test`; includes real Redis 7 Lua budget & subscriber reconnect recovery; `FIXTURE_AFTER_NPM_TEST=0,0`) |
| `npm run test:contract` | **Pass** | 5 files, **18/18** passed (includes `/scorecard`, R3/R7 HTTP Ask, and opt-in/default-off WS 101 `X-Krikbuzz-Instance`) |
| `node node_modules/@playwright/test/cli.js test tests/e2e/match.spec.ts --workers=1` | **Pass** | **6/6** passed (25.7 s) |
| `npm run test:e2e` (run 1 / run 2) | **Pass** | **27/27** (1.0 m) and **27/27** (57.0 s) — zero startup flakes |
| Local gate selection (`verification.py --profile local`) | **Pass** | **31/31** gates passed (`exit 0`, run `20261226T162758-8677ad31`); `SIM-1` 30 balls / 60,236 ms / max gap 2,152 ms |
| Direct & proxied WS 101 header probe | **Pass** | `18301` → `api-a`, `18302` → `api-b`, `18080` → `api-a`, `18081` → `api-a` on both HTTP and WS 101 |
| `LOAD-1` / `LOAD-2` single (`18080`) | **Pass / Pass** | Run `20261226T163403-fffa648c`: 2,280/2,280, 0/0, p99 77 ms, max 80 ms, gap 2,108 ms |
| `LOAD-1` / `LOAD-2` balanced (`18081`) | **Pass / Pass** | Run `20261226T163541-36107a23`: 2,280/2,280, 0/0, p99 134 ms, max 135 ms, gap 2,081 ms, `api-a:28/api-b:22`, 8 backend switches |
| `LOAD-1` / `LOAD-2` scale (`18301` + `18302`) | **Pass / Pass** | Run `20261226T163720-dd1c18c8`: 2,280/2,280, 0/0, p99 63 ms, max 78 ms, gap 2,096 ms, `scaleMode=backend_identity`, `api-a:25/api-b:25`, **10/10 backend switches** |
| Capacity sweep (`18081`, 20 s each) | **Pass** | 100 (`1,000/1,000`, p99 100 ms, max 108 ms), 250 (`2,500/2,500`, p99 151 ms, max 153 ms), 500 (`5,000/5,000`, p99 110 ms, max 111 ms), 1,000 (`10,000/10,000`, p99 338 ms, max 368 ms); 0 errors/missing/dup/ooo |
| `AI-4` real provider | **Not renewed (historical)** | Prior Groq `qwen/qwen3.8-27b` 5/5 record in [docs/evidence/ai.md](../evidence/ai.md) is historical; not rerun in this local `LLM_MODE=degraded` pass |
| Physical devices (`BONUS-2`, `BONUS-3`) & public origin (`REL-1`, `RUN-1`) | **Unverified (external)** | Requires phone/VAPID delivery, real microphone, and authorized HTTPS/WSS origin |
