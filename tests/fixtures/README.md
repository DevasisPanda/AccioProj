# Fixture book and independent expected values

[Verification matrix](../README.md) · [Cricket rules](../../packages/cricket/README.md)

These paper test vectors specify expected results for future tests. Use synthetic players and accounts in isolated stores. Keep expected outcomes as literals verified by hand. Do not use the production reducer, answer builder or leaderboard sort to generate their own oracles.

## F1 · One over with eight deliveries

Cycle 1, innings 1, striker A, partner B, next C, bowler Z. The first two columns identify an arrival and its pre-delivery striker. The slot is `ballInOver`. Distinct deliveries can share a slot.

| seq | On strike | Outcome | Off bat | Extras | Legal | Slot | Score | Overs | CRR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | A | Wide | 0 | 1 | No | 0 | 1/0 | 0.0 | 0.00 |
| 2 | A | Four | 4 | 0 | Yes | 1 | 5/0 | 0.1 | 30.00 |
| 3 | A | No-ball and two | 2 | 1 | No | 1 | 8/0 | 0.1 | 48.00 |
| 4 | A | Single | 1 | 0 | Yes | 2 | 9/0 | 0.2 | 27.00 |
| 5 | B | Bye | 0 | 1 | Yes | 3 | 10/0 | 0.3 | 20.00 |
| 6 | A | Dot | 0 | 0 | Yes | 4 | 10/0 | 0.4 | 15.00 |
| 7 | A | Bowled | 0 | 0 | Yes | 5 | 10/1 | 0.5 | 12.00 |
| 8 | C | Two | 2 | 0 | Yes | 6 | 12/1 | 1.0 | 12.00 |

- A has 7 from 5, one four, no sixes, strike rate 140.00 and is out. B has 0 from 1. C has 2 from 1, strike rate 200.00. Next striker B at the start of over 2 if continuing.
- Extras are 3, comprising one wide, one no-ball and one bye. Z has 1.0 overs, 11 charged runs, one wicket and economy 11.00.
- The over is in bucket `11+`. Never settle at seq 6. A pick for over 1 is already locked at seq 1. Over 2 is open at seq 1 through 8 in a multi-over innings.
- Ask at seq 8 should identify A with 7 runs and Z with one wicket. An answer giving A the team's 12 is wrong even though 12 is a real number in this fact sheet.

## F2 · Chase, early finish and repeat

Use an isolated two-over match. First innings has 12 after F1, followed by six dots from a fresh bowler. The target is 13 in 12 legal balls. Chase sequence is six, four, two, wide. The first three legal balls reach 12/0 at 0.3 with 1 needed from 9, required rate 0.67. The wide wins at 13/0 (0.3). Grade that four-delivery over as `11+`. Void any second-over pick already submitted. Exactly one summary job per innings.

With the first delivery numbered 1, innings one closes at 14, chase closes at 18, cycle 2 begins at 19. A cursor of 16 after seq 20 receives precisely 17, 18, 19, 20. A cycle-1 job that finishes late still writes against its original key. Separately exercise a chase ending level at quota, all out on the tenth wicket and a win on the sixth legal ball.

## F3 · Prediction admission and settlement

Freeze just before the first delivery. Concurrent submissions from the same user for the same slot result in one 201 and one duplicate 409. Repeat using two separate database connections and opposite lock order against the first wide. If the append commits first the submission receives locked 409. If the prediction commits first, it remains eligible. Assert no accepted row can appear after a committed first ball.

Test totals 0, 5, 6, 10, 11 and 23. Against F1, picks `11+`, `6-10` and `0-5` earn 10, 3 and 0 respectively. Repeating settlement changes neither timestamps nor scores. Test a run-out with one completed run, a leg-bye, a first-ball wide and consecutive no-balls separately.

## F4 · Board order

Use ten scored slots for everyone. Build totals from legitimate cells of the scoring matrix. Distinct users have distinct IDs even when two display names match.

| ID | Exact | Adjacent | Misses | Points | First submitted at UTC |
| --- | --- | --- | --- | --- | --- |
| u1 | 3 | 0 | 7 | 30 | 10:02:00 |
| u2 | 0 | 10 | 0 | 30 | 10:00:00 |
| u3 | 3 | 0 | 7 | 30 | 10:01:00 |
| u4 | 3 | 0 | 7 | 30 | 10:01:00 |
| u5 | 3 | 1 | 6 | 33 | 10:05:00 |

Expected order is u5, u3, u4, u1, u2. Use ascending stable ID as the final tie break. Pending and void rows cannot change these ranks.

## F5 · Races during replay

Client has applied 40. Attach the socket, capture 43 and stall the first query. While blocked, deliver notifications 43, 45, 44, 44 and a commentary patch for 42. The database contains all rows to 45. Release the query. The only ball order on the wire is 41, 42, 43, 44, 45. The patch attaches once and the sync marker follows the drained prefix. Send 46 and check it arrives once. Repeat with a missing notification for 44 and with silence after a lost final 46.

## F6 · Sliding window

At fake times 0, 0, 0, 0 and 0 ms reserve five attempts for one account with distinct IDs. A sixth at 1 ms yields 429 and Retry-After 10. At 9,999 ms it is still blocked with Retry-After 1. At 10,000 ms it succeeds. Run on two servers sharing Redis, then the single-node fallback. A second user has independent allowance. Use a fresh quota for moderation tests.

## F7 · Hostile or unavailable model

Return malformed JSON, a 5 s delay, an unsupported name, a swapped score, a valid number with the wrong subject, a fabricated boundary, instruction-like chat and an unrelated career question. Check refusal or safe fallback for each. Verify normal banter and clear abuse separately. Include an empty scorebook and a tie for top runs. Complete a summary after the following cycle has begun.

## F8 · Browser recovery

Begin online at F1 seq 6. Disconnect before the wicket. Reopen offline and expect 10/0 at 0.4 marked as an offline snapshot. Restore connectivity after seq 8. Expect 12/1 at 1.0 with both missed events exactly once. No push or assertive announcement for historical wickets. Reconnect again without another delivery and expect no score change.
