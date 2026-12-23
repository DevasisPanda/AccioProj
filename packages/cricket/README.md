# Cricket rules and scoring engine

[Score fixtures](../../tests/fixtures/README.md) · [Persistence](../db/README.md) · [Prediction workflow](../../apps/server/README.md)

## Scope and pure interface

Implement `computeScorecard(balls)` as the reference fold over ordered deliveries for the active cycle. Use the same single-delivery transition for live updates and rebuilds. Keep states separate by innings and carry the first innings total into the chase. Empty input yields 0/0, 0.0 overs, CRR 0 and no target. Provide the configured limit and roster as immutable match context. The reducer never reads time, random numbers, sockets or storage.

For each input validate its match, increasing sequence, cycle, innings and participants. Reject impossible data at creation. When rebuilding, report the first offending key. A late commentary edit has no effect on the reducer. Preserve both innings in the internal state, even when the compact public score shows only the active one.

## Delivery transition

Let `L` be legal balls **before** the delivery in this innings. Its one-based over is `floor(L / 6) + 1`. Within that over it represents `(L mod 6) + 1` when legal and `L mod 6` when illegal. Repeated extras may have the same display position. Only `seq` identifies the delivery.

| Outcome | Legal | Batter runs | Balls faced | Team increase | Bowler charged | Physical runs used for strike |
| --- | --- | --- | --- | --- | --- | --- |
| Normal shot or dot | Yes | Off bat | 1 | Off bat | Off bat | Off bat |
| Wide | No | 0 | 0 | Extras ≥1 | All extras | Extras minus automatic one |
| No-ball with optional bat runs | No | Off bat | 1 | Off bat + one | Full total | Off bat |
| Bye or leg-bye | Yes | 0 | 1 | Extras ≥1 | 0 | Extras |
| Bowled, caught or LBW | Yes | 0 | 1 | 0 | 0 and one wicket | 0 |
| Run-out in supported fixture | Yes | Completed bat runs | 1 | Completed runs | Completed runs, no bowler wicket | Completed runs |

Restrict the generator to these combinations. A legal boundary is credited to the batter for a four or six off the bat. Also credit a boundary off a no-ball. Extra runs alone never count as a batter boundary. For this simulator use only one automatic penalty on no-balls, no combined extras types, no exotic dismissals and no incomplete running on wickets. This is the assignment's simplified scoring model.

1. Record pre-delivery participants. Add team runs, batter runs, extras by type and bowler charges. Record a batter faced ball for every outcome except a wide. Count a legal delivery only per the table.
2. Swap ends on odd **physical** runs. A penalty alone never swaps strike. On dismissal mark the named batter out, credit a bowler only for bowled, caught or LBW and replace the dismissed batter at that end if play continues. Never select a dismissed player again.
3. Check target, tenth wicket and legal-ball quota after **every** delivery. A chase can end on a wide. If the sixth legal delivery also ends the innings there is a single over settlement and a single innings job.
4. After six legal balls in a continuing innings, swap ends once more and choose a new eligible bowler. Continue the same bowler across illegal deliveries. Rotate at least five bowlers for a 20-over innings, no consecutive overs and at most four overs each. Use a fixed round-robin schedule to avoid exhausting choices.
5. Save the resulting projection including the terminal flags and the open prediction slot. The following tick starts the next innings or fresh cycle with a new pair. Never reset `seq`.

## Exact displays

| Quantity | Rule | Edge behaviour |
| --- | --- | --- |
| Team score | Sum totalRuns and count dismissals, at most ten | Reject play after terminal state within that innings |
| Overs | `floor(legalBalls / 6)`, literal dot, `legalBalls mod 6` | 5 → 0.5, 6 → 1.0, 11 → 1.5. Never decimal arithmetic on the display string. |
| CRR | `runs × 6 / legalBalls` | 0 before first legal ball |
| Strike rate | `batterRuns × 100 / ballsFaced` | 0 when none faced |
| Economy | `runsConceded × 6 / bowlerLegalBalls` | 0 with no legal balls. Flag sample size when ranking. |
| Target | First innings runs + 1 | Null in innings one |
| Required rate | `max(0, target − runs) × 6 / (oversLimit × 6 − legalBalls)` | Null before chase. 0 if won. Null if innings closed unsuccessfully or no balls remain and target unmet. |

Use integer counts until display. Prompt-compatible rounding uses two decimal places then numeric conversion for the wire. Show trailing zeroes for rates in the UI. Never divide by zero. Reconcile `sum(batter runs) + extras = team runs` and `sum(bowler runs) + byes + leg-byes = team runs`. Bowler wickets can be lower than team wickets.

## Simulator inputs

Seed two distinct 11-player rosters with ordered batting positions, initials or full names, and bowling eligibility. Keep the roster fixed for a cycle. A suggested starter distribution over 100 tickets is below. Tune later only after tests on composition and cadence.

| Dot | Single | Two | Three | Four | Six | Wide | No-ball | Wicket | Bye | Leg-bye |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 29 | 31 | 10 | 2 | 11 | 5 | 4 | 2 | 4 | 1 | 1 |

Draw simple byes and wides as one. A no-ball can add a chosen bat outcome from 0, 1, 2, 4 or 6. Generate legal bowled/caught/LBW dismissals. Support run-out accounting in the reducer even if the demo does not draw it. A supplied ticket stream makes edge cases reproducible in tests. Use no public deterministic override.

## Prediction math

Sum **every** delivery's total in the targeted match/cycle/innings/over. Bucket index is 0 for 0–5, 1 for 6–10, 2 for 11 or more. Use index distance for the table. Test all nine cells and every boundary.

| Pick vs actual | 0–5 | 6–10 | 11+ |
| --- | --- | --- | --- |
| 0–5 | 10 | 3 | 0 |
| 6–10 | 3 | 10 | 3 |
| 11+ | 0 | 3 | 10 |

An incomplete but started over receives points if the innings ends. An unbowled over is void. A zero-run completed over is scored in the first bucket. See [F2–F4](../../tests/fixtures/README.md) for worked examples.
