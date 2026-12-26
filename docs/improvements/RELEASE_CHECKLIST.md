# Krikbuzz Live — Release Checklist

[Roadmap](ROADMAP.md) · [Bug Tracker](BUG_TRACKER.md) · [Final Report](FINAL_REPORT.md)

- [x] All 13 defects (BUG-01..BUG-13) fixed with regression tests (unit/UI/YAML verified).
- [x] Mandatory API contract (H01–H10, W01) preserved unchanged.
- [x] `npm run check` passes (strict TypeScript + ESLint).
- [x] `npm run test:unit` passes (**72/72** across 8 files).
- [x] `npm run test:runner` passes (**24/24**).
- [x] `npm run build` passes (`dist/sw.js` excludes `/api/*`, includes `/theme-init.js`).
- [x] `tests/e2e/regressions.spec.ts` passes (**11/11**, Light/Dark Axe WCAG 2A/2AA clean, 320–1920 px overflow-free).
- [x] Before/after screenshots captured and visually inspected.
- [x] `python verification.py --list` classifies `LOAD-1` and `LOAD-2` as `realtime`.
- [x] `docker compose --profile scale config -q` passes.
- [x] `README.md`, 10 Mermaid diagrams, walkthrough answers, and `docs/improvements/*` synchronized.
- [ ] `npm run test:integration` (blocked: Docker Desktop stopped).
- [ ] `npm run test:contract` (blocked: Docker Desktop stopped).
- [ ] Live full-stack `tests/e2e/match.spec.ts` & `capabilities.spec.ts` (blocked: Docker Desktop stopped).
- [ ] 50-client single/dual/fault/capacity benchmarks (blocked: Docker Desktop stopped).
- [x] `AI-4` real-provider suite (`npm run test:providers`) — verified 5/5 pass (1.98 s) with Groq `qwen/qwen3.8-27b` + 10/10 live grounding/Hinglish/injection checks. See [docs/evidence/ai.md](../evidence/ai.md).
- [ ] Physical device `BONUS-2` (Web Push) and `BONUS-3` (microphone/speech) evidence (external device check).
- [ ] `REL-1` / `RUN-1` authorized HTTPS/WSS public deployment verification (external hosting).
