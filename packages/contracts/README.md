# HTTP and WebSocket contract catalogue

[Home](../../README.md) · [Decisions](../../docs/requirements.md) · [Contract tests](../../tests/README.md)

This is the source of wire names for the future server, worker, web client and black-box tests. **Required** means the brief or prompt pins the value. **Chosen** fills a gap so producers and consumers agree. Extensions must work alongside unmodified evaluator requests.

## Conventions

- Serve HTTP and WebSocket upgrades on one origin. Bodies and events use UTF-8 JSON with camelCase keys. Use `Authorization: Bearer <token>` for protected REST actions. Public reads, Ask and WS need no token. A valid admin may also perform ordinary fan actions.
- Match IDs are opaque strings such as `demo`. UUIDs travel as strings. Numbers such as `innings`, `over`, `points` and `seq` are JSON integers. Serialize a PostgreSQL BIGINT only after checking the JavaScript safe-integer range. Timestamps use UTC ISO 8601 except `serverTimestamp`, which is Unix milliseconds measured on the server at append, immediately before commit. Never refresh it during replay.
- Parse `since` as one unsigned decimal integer in the safe range. Missing means 0. Reject fractions, negative signs, exponents, blank, repeated values and overflow. A valid REST cursor above the latest returns an empty list. A WS cursor above the stored high-water mark closes with 1008 so the browser explicitly resynchronizes.
- For protected calls authenticate, authorize, then validate input and resource existence. Reject malformed JSON and invalid typed inputs with 400. Unknown match on a valid call gives 404. No SQL errors, stack traces or raw model text in error responses.
- Default error envelope is `{"error":"human-readable message"}`. Preserve the fixed strings below. Use 401 for missing, invalid or expired credentials and 403 for wrong role. Public responses and room events must never contain hashes, email addresses or tokens. The authenticated user's own signup/login response is the stated exception for email and token.

## Required operations

Exact routes and methods are fixed. Where the sources do not set a success status or wrapper, the **chosen** detail below becomes the internal agreement.

| ID | Method and path | Input and access | Success | Negative checks |
| --- | --- | --- | --- | --- |
| H01 | `GET /api/health` | Public | 200 exactly `{"status":"ok"}` after DB probe | Chosen 503 `{"status":"unavailable"}` on DB failure |
| H02 | `POST /api/auth/signup` | Public `{email,password,name}` | 201 `{token,user}`, user.role always `fan` | 400 invalid, 409 duplicate normalized email. Ignore any role field. |
| H03 | `POST /api/auth/login` | Public `{email,password}` | 200 `{token,user}` | 400 invalid shape, 401 same generic message for unknown email and bad password |
| H04 | `GET /api/matches` | Public | 200 list including active `demo`. Chosen bare `Match[]` | A healthy demo must never be silently absent |
| H05 | `GET /api/matches/:id/balls?since=<seq>` | Public, optional cursor | 200 `{"balls":[...]}`. Every `Ball` strictly after cursor through captured head, ascending, all cycles | 400 bad cursor, 404 unknown match |
| H06 | `POST /api/matches/:id/predictions` | Bearer `{innings,over,bucket}` | Chosen 201 `{prediction}` | 400 invalid, 401, 404, 409 locked or duplicate |
| H07 | `GET /api/matches/:id/leaderboard` | Public | Chosen 200 bare `Leader[]` for visible cycle, empty `[]` allowed | 404 |
| H08 | `POST /api/matches/:id/chat` | Bearer `{text}` | 201 chosen `{message}` | 400, 401, 404, 422 moderation, 429 quota, chosen 503 unresolved moderation |
| H09 | `POST /api/matches/:id/ask` | Public `{question}` | 200 exactly `{"answer":"..."}` for answer **or refusal** | 400 empty or invalid question, 404 unknown match, 503 inaccessible facts |
| H10 | `POST /api/matches/:id/simulate` | Admin bearer, no body or `{}` | Chosen 200 `{ball,scoreboard}` after one commit | 401 unauthenticated, 403 fan, 404 unknown match, 400 unsupported control |
| W01 | `/ws?matchId=<id>&since=<seq>` | Public WebSocket, optional cursor | Upgrade, ordered JSON text frames, no subscribe message required | Invalid match, missing match or invalid cursor closes 1008 |

### Input constraints

- `email` trimmed, validated and case-normalized. `password` at least 8 characters for signup, chosen maximum 128, preserve spaces exactly. `name` trimmed, chosen 1–60 characters. Require strings. Never copy arbitrary keys onto the user record.
- `innings` numeric 1 or 2. `over` integer from 1 through the match limit. `bucket` is exactly one of the strings `"0-5"`, `"6-10"`, `"11+"`. Never accept client points, user ID, timestamps or an implicit current-over pick. An optional `X-Prediction-Cycle` header from the web client detects stale UI. Its absence is valid.
- `text` trimmed length 1–300 Unicode code points. `question` trimmed length 1–500 by choice. Reject non-strings and blank input. Restrict body size separately at the server.
- HTTP 409 when locked must be `{"error":"Predictions for this over are locked"}`. An already submitted open slot gives `{"error":"Prediction already submitted for this over"}`. Check lock before duplicate when both apply.
- HTTP 429 must be `{"error":"Rate limit exceeded. Max 5 messages per 10 seconds."}` with `Retry-After` as whole seconds rounded up. HTTP 422 must be `{"error":"Message blocked by moderation","reason":"..."}`. Use a safe reason category.

### Supporting operations

These complete the requested screens. X01 is explicitly requested in prompt step 6, X04 in the bonus work. The other reads and unsubscribe operation are design choices.

| ID | Method and path | Access and result |
| --- | --- | --- |
| X01 | `GET /api/matches/:id/chat?limit=50` | Public, default 50, chosen range 1–100. 200 `{messages: Message[]}` with latest approved rows oldest first. |
| X02 | `GET /api/matches/:id/predictions/me` | Bearer, 200 `{predictions: Prediction[]}` restricted to caller, current, immediately preceding and already open upcoming cycle. |
| X03 | `GET /api/matches/:id/summaries?cycle=<n>` | Public, default visible cycle. 200 `{summaries: Summary[]}` ordered by innings. |
| X04 | `POST /api/push/subscribe` | Bearer `{matchId,subscription:{endpoint,keys:{p256dh,auth}}}`. 201 new, 200 same-owner renewal, `{subscribed:true}`. |
| X05 | `DELETE /api/push/subscribe` | Bearer `{matchId,endpoint}`. 204 idempotent removal for this user and match only. |
| X06 | `GET /api/push/key` | Public. 200 `{publicKey: string \| null}`. A null key means wicket alerts are unavailable. |

Bad limit, cycle or subscription shape gives 400. Unknown match gives 404. Reject attempts to take over another user's subscription. Never return subscription secrets in a public payload.

## Shared value shapes

Here `?` after a type means an explicit `null` is allowed. An array may be empty. The following names are the chosen JSON fields. All score values derive from a single committed prefix.

| Type | Fields and meaning |
| --- | --- |
| User | `id, email, name, role` with role `fan` or `admin` |
| Match | `id, title, teamA, teamB, status, matchCycle, currentInnings, oversLimit, latestSeq, scoreboard, recentBalls, nextPrediction`. Teams are display strings. `recentBalls` contains up to 24 most recent Ball rows ascending for initial display, ending at latestSeq. |
| Slot | `matchCycle, innings, over`. `nextPrediction` is Slot or null. Empty demo offers cycle 1, innings 1, over 1. |
| Scoreboard | `matchCycle, innings, throughSeq, battingTeam, bowlingTeam, runs, wickets, legalBalls, overs, crr, target, requiredRate, inningsComplete, cycleComplete, batters, bowlers`. `overs` is text. Target and requiredRate may be null. `throughSeq` matches the delivered seq. |
| Batter | `name, runs, balls, fours, sixes, strikeRate, isOut`. Use a unique roster name within each team. |
| Bowler | `name, legalBalls, overs, runsConceded, wickets, economy` |
| Ball | `id, matchId, seq, matchCycle, innings, overNumber, ballInOver, isLegal, strikerName, nonStrikerName, bowlerName, runsOffBat, extrasRuns, extrasType, totalRuns, isWicket, wicketType, dismissedBatter, commentary, createdAt, serverTimestamp`. Dismissal fields and commentary may be null. |
| Prediction | `id, matchId, matchCycle, innings, over, bucket, status, pointsAwarded, scoredAt, createdAt`. Status `pending`, `scored` or `void`. Nullable points and scoredAt distinguish pending/void from a scored miss. |
| Leader | `userId, name, points, predictionsCount, exactHits`. Rank is one-based array position. HTTP and WS use the same ordering and chosen top 50. |
| Message | `id, matchId, userId, userName, text, createdAt`. Stable order by createdAt then id. |
| Summary | `matchId, matchCycle, innings, throughSeq, summaryText, highlights, createdAt`. Exactly three strings in highlights. |

### Example delivery and response

This hypothetical H05 response follows the first event of [fixture F1](../../tests/fixtures/README.md). Its over is open for play and already closed to predictions.

```json
{
  "balls": [
    {
      "id": "00000000-0000-4000-8000-000000000001",
      "matchId": "demo",
      "seq": 1,
      "matchCycle": 1,
      "innings": 1,
      "overNumber": 1,
      "ballInOver": 0,
      "isLegal": false,
      "strikerName": "A",
      "nonStrikerName": "B",
      "bowlerName": "Z",
      "runsOffBat": 0,
      "extrasRuns": 1,
      "extrasType": "wide",
      "totalRuns": 1,
      "isWicket": false,
      "wicketType": null,
      "dismissedBatter": null,
      "commentary": null,
      "createdAt": "2026-01-01T00:00:00.000Z",
      "serverTimestamp": 1767225600000
    }
  ]
}
```

## W01 event catalogue

Every event is a complete JSON object. Events marked additive supply state the UI needs. No event other than `ball` advances the delivery cursor. Consume frames by `type` even when another event carries a `seq`.

| Type | Payload keys besides `type` | Receiver behaviour |
| --- | --- | --- |
| `ball` | `matchId, seq, ball, scoreboard, serverTimestamp, nextPrediction` | Required type and integer seq. The nested seq, scoreboard.throughSeq and outer seq agree. Both serverTimestamp values agree. Scoreboard and slot reflect that delivery. |
| `commentary` | `matchId, seq, commentary` | Patch exactly that delivery. Ignore repeated identical lines. |
| `leaderboard` | `matchId, matchCycle, throughSeq, leaderboard` | Replace matching board at a newer revision. Refetch personal history after settlement. |
| `chat` | `matchId, message` | Merge by message.id and sort deterministically. |
| `innings_summary` | `matchId, matchCycle, innings, summary` | Merge by match, cycle and innings. Never attach a previous cycle to the new one. |
| `synced` | `matchId, throughSeq` | Additive replay-complete marker after the pending queue drains. It cannot advance the client's cursor. |

Example of a late patch is `{"type":"commentary","matchId":"demo","seq":1,"commentary":"Z sends down a wide to A."}`. A client already at sequence 8 remains at 8.

## Compatibility checks

1. Contract suites use literal method, path, status and required keys from this page. A generated client alone cannot detect a coordinated server and client typo.
2. Test required calls without optional headers and without the extensions. Verify `since=0`, omitted cursor, equality with head, cross-cycle suffixes and long histories.
3. Keep database-only state such as job IDs, scoring changes and internal counters outside public models. Validate both fresh and replayed frames with the same codec.
4. Apply additional fields only in documented additive locations. Health and Ask success bodies stay exact. Preserve case, dashes in buckets, event spellings and the 409/422/429 messages.
