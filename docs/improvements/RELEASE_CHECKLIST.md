# Krikbuzz Live — Release Checklist

[Roadmap](ROADMAP.md) · [Bug Tracker](BUG_TRACKER.md) · [Closeout Review](CLOSEOUT_REVIEW.md) · [Final Report](FINAL_REPORT.md)

- [x] All 13 original defects (BUG-01..BUG-13) and closeout items (R1–R8) fixed with regression tests.
- [x] Mandatory API contract (H01–H10, W01) preserved unchanged.
- [x] `npm run check` passes (strict TypeScript + ESLint).
- [x] `npm run build` passes (`dist/index.html` 0.80 kB, `sw.js` 2.35 kB, CSS 48.00 kB, JS 399.47 kB).
- [x] `npm run test:runner` passes (**25/25**); `unbound_test_files` is empty (`[]`).
- [x] `npm test` passes on fresh isolated `krikbuzz_closeout_test` (**88/88** unit, **19/19** integration, **18/18** contract; `FIXTURE_AFTER_NPM_TEST=0,0`).
- [x] `node node_modules/@playwright/test/cli.js test tests/e2e/match.spec.ts --workers=1` passes (**6/6**).
- [x] Two complete `npm run test:e2e` runs pass (**27/27** each, 1.0 m and 57.0 s).
- [x] Local gate selection (`verification.py --profile local`) passes (**31/31**, run `20261226T162758-8677ad31`, `SIM-1` 30 balls / 60,236 ms / max gap 2,152 ms).
- [x] Direct & proxied WS 101 `X-Krikbuzz-Instance` identities verified (`18301` → `api-a`, `18302` → `api-b`, `18080` → `api-a`, `18081` → `api-a`).
- [x] `LOAD-1`/`LOAD-2` pass on single (`18080`), balanced (`18081`), and two-node `scale` (`18301`+`18302`, `backend_identity`, `25/25`, 10/10 switches).
- [x] Capacity sweep passes `100`–`1,000` clients (20 s each, 0 errors/missing/dup/ooo, 1,000 clients p99 `338 ms` / max `368 ms`).
- [x] `infra/README.md` documents BOM-free PowerShell `.env` setup; `tests/contract/harness.ts` emits safe readiness metadata.
- [ ] Current-revision `AI-4` real-provider suite (`npm run test:providers`) — prior Groq 5/5 in [docs/evidence/ai.md](../evidence/ai.md) is **historical** and was not renewed in this `LLM_MODE=degraded` pass.
- [ ] Physical device `BONUS-2` (Web Push) and `BONUS-3` (microphone/speech) evidence (external device check).
- [ ] `REL-1` / `RUN-1` authorized HTTPS/WSS public deployment verification (external hosting).
