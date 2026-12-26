# Krikbuzz Live — UI Redesign Status

[Roadmap](ROADMAP.md) · [Design Guide](../../DESIGN.md) · [Final Report](FINAL_REPORT.md)

| ID | Priority | Item | Status |
| --- | --- | --- | --- |
| UI-IMP-01 | P1 | Fix BUG-04 (prediction session race), BUG-05 (AuthDrawer abort & focus), BUG-06 (terminal match result) | Verified (`regressions.spec.ts`) |
| UI-IMP-02 | P1 | Fix BUG-08 (landscape `812×375` + mobile portrait unpinned scoreboard & scroll padding) | Verified (`regressions.spec.ts` + screenshots) |
| UI-IMP-03 | P2 | Fix BUG-09 (independent panel states), BUG-10 (chat draft safety), BUG-11 (chat scroll + unread count) | Verified (`regressions.spec.ts`) |
| UI-IMP-04 | P2 | Light / Dark / System theme toggle with no-flash external `/theme-init.js` and strict CSP | Verified (`regressions.spec.ts` + screenshots) |
| UI-IMP-05 | P2 | Enhanced scoreboard: crease strip (striker `*`, non-striker, bowler, partnership, extras), previous innings, innings-scoped Last 6 | Verified (screenshots) |
| UI-IMP-06 | P2 | Expandable scorecard: batting/bowling tables, extras, FoW, partnerships, innings 1/2 switcher, `.table-wrapper` accessibility | Verified (`regressions.spec.ts` + screenshots) |
| UI-IMP-07 | P2 | Grounded SVG cricket charts (`charts.tsx`): runs/over, cumulative chase worm, run rate, scoring mix, top batters + data table disclosures | Verified (`regressions.spec.ts` + light/dark screenshots) |
| UI-IMP-08 | P2 | Commentary feed: over totals, distinct `W`/`6`/`4`/extra styles, previous-game recap toggle, windowing + Load older + Jump to live | Verified (build + screenshots) |
| UI-IMP-09 | P2 | Predictions & leaderboard: settlement explanation, accuracy %, streak, personal rank `#51+`, top-3 badges, previous-cycle standings | Verified (build + unit/UI) |
| UI-IMP-10 | P2 | Chat & Ask UI: initials avatars, char counter, 429 countdown, situation-aware Ask chips, AI badge, `en-IN`/`hi-IN` voice selector | Verified (build + screenshots) |
| UI-IMP-11 | P2 | HTTP 403 admin downgrade, push subscription server reconciliation, offline sync timestamp/age | Verified (build) |
