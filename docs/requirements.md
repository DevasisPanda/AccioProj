# Requirements and interpretation register

[Home](../README.md) · [Plan](../IMPLEMENTATION_PLAN.md) · [Test matrix](../tests/README.md)

## The two sources

**Brief** means the user's “Full Stack Developer · Build” problem statement, including the evaluation checklist and walkthrough. **Prompt** means the attached “Role & Objective” document, with architecture step 0 and implementation steps 1 through 9. The current request authorizes planning only. The prompt's implementation verbs apply to subsequent work.

The brief sets the user experience, public integration contract, rubric and bonus goals. The prompt specifies a compatible reference stack, concrete persistence, exact status codes, concurrency algorithms, test commands and the expected screens. Preserve the numbered order. All ten numbered sections have a guide, including architecture.

## Product outcomes and evidence

| ID | Source and points | Observable outcome | Step owners | Required evidence IDs |
| --- | --- | --- | --- | --- |
| M1 | Both · 10 | A new fan can sign up and log back in. Neither a forged role nor the UI grants admin access. | 02, 03, 08 | AUTH-1, AUTH-2, HTTP-1, UI-2 |
| M2 | Both · 12 | Every delivery is durable, including illegal balls. Score, overs, rates and rosters reconcile after restart and repeat cycles. | 01, 03 | DB-1, SCORE-1, SCORE-2, SIM-1, SIM-2, HTTP-2 |
| M3 | Both · 20 | All 50 live clients receive every ball in under 1 s. Ten reconnect after 15 s with exact ordered suffixes. | 04, 08, 09 | WS-1, WS-2, WS-3, LOAD-1, LOAD-2 |
| M4 | Both · 15 | A fan picks the next over once, locks on delivery one and sees points and rankings update at close. | 05, 08 | PRED-1, PRED-2, PRED-3 |
| M5 | Both · 10 | Fans see approved messages immediately. The sixth attempt in 10 s gets 429. Abuse gets 422 when within quota. | 06, 08 | CHAT-1, CHAT-2, CHAT-3 |
| M6 | Both · 18 | Commentary arrives independently. Answers identify supported match facts and decline unsupported requests without fabricated values. | 06, 07, 09 | AI-1, AI-2, AI-3, AI-4 |
| M7 | Both · part of engineering | A phone user can follow, predict, chat, ask and recover. Every control works with the keyboard and status changes are understandable. | 08 | UI-1, UI-2, UI-3 |
| ENG | Both · 15 including UX | Fresh setup, focused commits, contract coverage, measured latency, test reports and walkthrough. | 00–09 | BASE-1, HTTP-1, HTTP-2, HTTP-3, RUN-1, REL-1 |
| G1 | Brief good-to-have · prompt step 4 | Two instances share updates through Redis behind one origin. Only one scheduled writer advances a due tick. | 03, 04, 06, 09 | SCALE-1, CHAT-1, LOAD-1 |
| G2 | Brief good-to-have · prompt step 7 | One durable summary per innings with exactly three factual highlights survives cycle rollover. | 07, 08 | AI-5, UI-1 |
| B1 | Bonus | The last known scorecard opens offline with a visible age and state. | 08, 09 | BONUS-1 |
| B2 | Bonus | An opted-in fan receives a live wicket notification. Replay never triggers another send. | 08, 09 | BONUS-2 |
| B3 | Bonus | A fan can dictate an editable question, submit it and optionally hear the verified answer. | 08, 09 | BONUS-3 |

The brief describes a **+30 bonus category** for working bonus functionality. It does not promise separate points per feature. Plan all three independently. Report live proof for each one. Missing enhancements never excuse a failed mandatory gate.

## Fixed by the prompt

- Match ID `demo`, unbroken cadence, nondecreasing cycle numbers, increasing integer sequences across cycles, strict `seq > since`, and the complete route/status contract in the [catalogue](../packages/contracts/README.md).
- PostgreSQL uniqueness, role enforcement, a real LLM adapter, Redis sliding window with a single-node development fallback, buffer-and-drain replay, live leaderboard, three highlights, and a separate post-broadcast commentary update.
- Six legal deliveries per over. Wides and no-balls are illegal for overs. A no-ball counts toward a batter's balls faced under this assignment. Byes and leg-byes do not charge the bowler.
- The prompt gives a p99 threshold. The brief says every ball to every client. Record p99 **and** maximum and fail on any missing, late or duplicate live sample. Never mix replay age into live latency.

## Project decisions where inputs leave room

These are baseline choices for a coherent build. They can be revisited together with their tests. The right column explains what would otherwise be ambiguous.

| ID | Chosen behaviour | Why and where to verify |
| --- | --- | --- |
| D01 | npm workspaces, React + Vite + TypeScript + Tailwind, Express + native `ws`, Drizzle + PostgreSQL, ioredis, Nginx, Python orchestration. | All are within the reference options. One language for domain and web. Keep verification independent of application state. BASE-1. |
| D02 | Start with India vs Australia, two 20-over innings and a 2,000 ms target interval. Close on 10 wickets, quota or a successful chase. A tie stands. | Allows headroom below 3,000 ms. No super over, pauses or external feed needed. SIM-1. |
| D03 | `demo` stays discoverable as live. The closing snapshot stays visible until the next delivery starts the next innings or cycle. The next slot can already point to that new innings or cycle. | Avoid erasing the result and avoid idle breaks. Scoreboards are always labelled with their own cycle and innings. SIM-2. |
| D04 | Offer exactly the nearest unstarted over. The first recorded delivery locks it even if illegal. At six legal balls the next over stays open until its first delivery. | Resolves “strictly ahead” against “next over”. No far-future picks. Expose the open tuple in snapshots. PRED-1. |
| D05 | Scope rankings to the visible cycle. Grade partial overs when the innings ends. Void unstarted overs, with no points and no effect on ranking. Show previous results in personal history. | The same match ID lives forever. A fresh game should have a fair board. PRED-2 and PRED-3. |
| D06 | Use public match reads, WS and Ask. Require bearer auth for chat writes, predictions, private history and push registration. Admin simulation means append one server-generated delivery. | The required callers need no extra credentials. No public override or pause control can stop the demo. HTTP-1 through HTTP-3. |
| D07 | Top scorer defaults to the highest individual innings in the visible cycle, including both sides that have batted. State scope and report ties. Explicit innings/team filters narrow the query. | Eliminates ambiguity in the chase. Ground answers in one captured database snapshot. AI-2. |
| D08 | Count valid chat attempts before moderation per user across matches. Reject clear abuse with 422. If moderation is unavailable and the local policy cannot classify confidently, return 503 and publish nothing. | Preserves quota, normal banter and safety under timeouts. CHAT-1 through CHAT-3. |
| D09 | Use the configured provider for live evaluations. Local degraded mode is visible and deterministic. Constrain claims to verified facts and sentence patterns. | Model outages cannot change scores, create facts or falsify live AI evidence. AI-1 through AI-5. |
| D10 | Keep browser bearer state in memory and session storage for same-tab reload. Cache only public score data offline. | Limits session persistence. Script injection remains a risk, addressed in [operations](../infra/README.md). UI-2 and BONUS-1. |
| D11 | Public matches and board return bare arrays. Additional history reads, metadata, sync marker and optional stale-cycle header are additive. | Unspecified response shapes are frozen for agents in the contract catalogue. Required payloads work without extensions. HTTP-2 and HTTP-3. |
| D12 | No history truncation for balls. Use a compact snapshot and recent rows for normal browser entry. Explicit full-history requests still return every row through a captured upper bound. | A continuously running demo makes a default full replay expensive. WS-1 and HTTP-2. |

## Deliberate limits

The simulator uses documented scoring rules and synthetic deliveries. No bets, money, external sports licences, multi-match tournament management, password reset, account federation, billing or paid prediction markets are requested. The 100,000-fan question is a capacity discussion. It is separate from the measured 50-client acceptance target.

## Change procedure

Record the decision ID, changed assumption, affected routes, fixtures and task IDs in a handoff. Update the owning document first. Preserve external compatibility or obtain explicit user direction for a breaking change. A stricter local preference must never cause an evaluator request allowed by the brief to fail.
