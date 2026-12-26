# Krikbuzz Live — Roadmap Status

[Home](../../README.md) · [Bug Tracker](BUG_TRACKER.md) · [Final Report](FINAL_REPORT.md)

| Phase | Goal | Status |
| --- | --- | --- |
| Phase 0 | Baseline audit, Git check, `docs/improvements/*` trackers | Verified |
| Phase 1 | Fix all 13 confirmed defects (BUG-01..BUG-13) with regression tests | Verified (unit/UI/YAML); DB/2-node reruns pending Docker |
| Phase 2 | AI budgets (Redis shared adapter + headroom), circuit breaker, telemetry, EN/HI/Hinglish Ask, commentary & summary polish, AI status badge | Verified (unit); `AI-4` live trial blocked without key |
| Phase 3 | Broadcast-grade Light/Dark/System theme, crease strip, expanded scorecard, grounded SVG charts, chat/predict/leaderboard/Ask polish | Verified (build + Playwright + screenshots) |
| Phase 4 | Non-ball Redis subscriber recovery, streaming integrity-checked H05, `/balls/page`, `FOR SHARE` predictions, `RoomHub`/relay metrics, `X-Krikbuzz-Instance` proof, `capacity.ts` | Implemented & unit-verified; live DB/Redis/load rerun pending Docker |
| Phase 5 | Trusted proxy forwarding, shared Redis auth rate limiter, security headers, strict CSP, `/api/ops/status`, non-root multi-stage Dockerfile | Implemented & static/YAML-verified; container build pending Docker |
| Phase 6 | Forward migration `0001_operational_indexes.sql`, bounded repair scan, safe hourly outbox compaction, `reconcileMatchState`, batched push worker | Implemented & unit-verified; migration run pending Docker |
| Phase 7 | Offline coalesced IDB + sync age, push status reconciliation, EN/HI voice selector & cancel safety | Implemented & build/UI-verified; physical device tests external |
| Phase 8 | Expanded unit (72), runner (24), Playwright regression (11), integration/contract/capacity suites | Verified (offline suites); live suites pending Docker |
| Phase 9 | README, 10 Mermaid diagrams, walkthrough answers, `FINAL_REPORT.md`, clean Git commits | Verified |
