# Krikbuzz Live — AI Improvements Tracker

[Roadmap](ROADMAP.md) · [Bug Tracker](BUG_TRACKER.md) · [Final Report](FINAL_REPORT.md)

| ID | Priority | Description | Status | Verification |
| --- | --- | --- | --- | --- |
| AI-IMP-01 | P1 | Fix BUG-01 scope validation (unknown teams, players, innings 0/3+/5th+, bowled/future overs, team-innings mismatch) | Verified | `tests/unit/ai.test.ts` (17/17 pass) |
| AI-IMP-02 | P1 | Fix BUG-02 batting vs bowling metric disambiguation (`runsConceded`, `economy`, `wickets`, `ballsBowled`, `oversBowled` vs batting metrics) | Verified | `tests/unit/ai.test.ts` (pass) |
| AI-IMP-03 | P1 | Fix BUG-03 strict closed moderation category enum rejecting contradictory/arbitrary outputs; safe fallback & 503 policy | Verified | `tests/unit/ai.test.ts` (pass) |
| AI-IMP-04 | P1 | Shared Redis + in-process provider budgets (`createRedisBudgetAdapter`), reserved interactive headroom, circuit breaker, bounded retry, token telemetry | Verified | `tests/unit/ai-budget.test.ts` (7/7 pass) |
| AI-IMP-05 | P1 | Expanded grounded Ask (partnerships, extras, highest/expensive over, last 1/6/12 balls, FoW, match result, prediction leader, EN/HI/Hinglish) | Verified | `tests/unit/ai.test.ts` (pass) |
| AI-IMP-06 | P2 | Varied grounded commentary (3–4 templates per outcome, zero invented details, terminal delivery result context) | Verified | `tests/unit/ai.test.ts` (pass) |
| AI-IMP-07 | P2 | Deduplicated 3-highlight innings summaries safe for 0-wicket / short innings with terminal match result | Verified | `tests/unit/ai.test.ts` (pass) |
| AI-IMP-08 | P2 | AI availability indicator via `GET /api/ai/status` backed by `getAiStatus(config)` | Verified | `npm run build` + `npm run test:unit` |
| AI-IMP-09 | P2 | Contextual abuse rejection case in `tests/providers/provider.test.ts` | Implemented / Blocked (no live key run) | `npm run test:providers` (requires real key) |
| AI-IMP-10 | P2 | Distinct phrasing variants validated strictly against server-computed `factIds` | Verified | `tests/unit/ai.test.ts` (pass) |
