# Server implementation guide

[Architecture](../../ARCHITECTURE.md) · [Routes](../../packages/contracts/README.md) · [Database](../../packages/db/README.md) · [Realtime](../../docs/realtime.md)

## HTTP lifecycle and identity

Create the app independently of listening or scheduling. Configure same-origin routing, a bounded JSON parser, request IDs, sanitized logs and consistent error mapping. Reject unknown write fields except the deliberately ignored signup role. Validate body types before trimming. Health performs a short database probe and exposes the exact public status only. Use separate internal diagnostics for dependency detail.

1. **Signup** normalizes email and name and preserves the password. Use a maintained Argon2id library with independent salts. Start with 19 MiB, two iterations and one lane, then measure memory and latency under concurrent signups. Keep hashing outside the transaction and bound concurrent work. See [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
2. Explicitly insert a fan regardless of a supplied role. Rely on normalized email uniqueness for a race. Return 409 on a duplicate. Construct a fresh public user object. Never serialize the hash.
3. **Login** fetches a canonical user and verifies the supplied password using the library's verifier. Use a fixed dummy hash for nonexistent users. Return a uniform 401, rate-limit repeated attempts and avoid distinguishing account existence in login failures.
4. **Token** signs `sub, email, name, role, iss, aud, iat, exp` with a configured high-entropy `JWT_SECRET` and a fixed allowed algorithm. Chosen lifetime is one hour. Verify signature, issuer, audience, expiry and subject with a standard library. Re-read the current user and role before protected actions. Follow [JWT best practices](https://www.rfc-editor.org/rfc/rfc8725.html).
5. **Guards** resolve identity before the handler, never from posted `userId` or `role`. A missing or invalid bearer produces 401. A valid fan on simulation receives 403 before any match change. Expiry while a form is open should lead to reauthentication.
6. **Seed** initializes demo, versioned rosters and an admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Repeat seed preserves existing data. If the admin email belongs to a public fan, fail and flag the conflict. Never silently promote or reset an existing account.

## Match flows

- **Boot** after migration and seed. Establish the room relay and reconciliation loop, then start a short scheduler poll when `ENABLE_SIMULATOR` is unset or true. One configured demo is mandatory. In an isolated deterministic test only, disable automatic ticking.
- **Tick** inspect due matches approximately every 100 ms. Prevent reentrant polls in-process. [Append transaction A](../../packages/db/README.md) decides eligibility across nodes. For a scheduled commit set the next due time from the actual tick plus 2 s. Avoid accumulating overdue debt after an outage.
- **Manual action** invokes that writer once after admin authorization. Do not postpone the next automatic tick or expose a pause command. A simultaneous manual and scheduled call can legitimately create two consecutive deliveries. Two schedulers competing for one due slot can create only one.
- **Read** return snapshots, recent deliveries, open slot and head from one coherent view. H05 returns every missed ball. Unknown match is distinct from a known empty match. Support long reads without holding the writer lock or starving the regular pool.
- **Shutdown** stop accepting new work, cancel polls, finish short transactions, close sockets for retry, release job leases or let them expire, then close connections. A process restart uses persisted state.

## Predictions and leaderboard

Compute the Slot in one domain function shared by snapshot, submit and append paths. Inputs include the latest delivered over, whether it has started, terminal flags, current cycle and innings limit.

| Committed state | Offered slot |
| --- | --- |
| No deliveries | Cycle 1, innings 1, over 1 |
| Over k has any delivery, including a wide, and k is below the limit | Same innings, over k+1, even between overs |
| Last allowed over started and innings still active | None until the next innings or cycle is known to start |
| Innings one closed | Same cycle, innings 2, over 1 |
| Innings two closed for the looping demo | Next cycle, innings 1, over 1 |
| Permanently completed non-demo | None |

Terminal rows take priority. Slot availability does not imply a particular user has not already picked. A stale client submitting just innings and over is evaluated against the current slot. The UI also supplies the optional cycle header to prevent a repeated tuple from being misapplied.

**Admission.** Validate input using H06, lock the match row, compare the entire offered slot, then verify no ball exists for the tuple. A valid but unavailable or past over returns locked 409. Insert and use unique conflict for duplicate 409. Never rely on a read performed before acquiring the lock.

**Settlement.** On the sixth legal ball or earlier innings end, sum all rows for this over within the append transaction. Apply [the matrix](../../packages/cricket/README.md) only to pending predictions. Grade the started over once. Void any other pending over in the ended innings that can no longer occur. A retry must update zero formerly scored rows. Emit a board event after commit and a reset on the first ball of a new cycle.

**Ranking.** Group scored rows for the visible match cycle by user. Sum points, count scored predictions and exact hits and take minimum submission time among those rows. Sort points descending, exact hits descending, earliest time ascending and user ID ascending. Project public names only and return the first 50. Carry a stable `throughSeq` revision on WS boards. Refresh private pending, scored and void history on login, settlement, reconnect and cycle change.

## Chat sequence

1. Authenticate, check match, validate and trim. Reject oversized or empty input before spending quota. Use a unique reservation ID per attempt.
2. Use `ratelimit:chat:<userId>` in Redis. Within **one atomic script**, use server time, prune scores at or before `now − 10000`, count remaining reservations, reject at five or add a unique member with millisecond score and expiry. On rejection compute seconds until oldest expiry, rounding up. Never extend the window by adding rejected attempts.
3. For deliberately Redis-free single node development, use one process-local queue per user with the same clock and cutoff. Remove idle entries. In scale mode an unavailable shared limiter yields 503. Never silently multiply the allowance.
4. Apply [moderation](../../packages/ai/README.md) after reservation and outside database transactions. Blocked or unresolved attempts still consume that reservation. HTTP 429 takes precedence once exhausted. Never log a rejected body.
5. For approved input only, persist the user ID, server-resolved display name and plain text plus one outbox event in one transaction. Respond 201 with the same message ID. Merge the response and the WS echo by ID. X01 returns only persisted approved records.

## Ask and push

H09 bounds question size and concurrent requests. Build a coherent fact snapshot before invoking the model. Place any abuse controls on this route independently of chat. Do not require authentication for questions. Use [the AI policy](../../packages/ai/README.md) for failures. X04 and X05 bind subscriptions to the authenticated user and match, validate endpoints and enforce the [outbound policy](../../infra/README.md).

## Review hazards

Check that requests cannot choose their own actor, that a DB error cannot appear as a duplicate rejection, and that slow model calls cannot hold the match row lock. Simulate two connections racing at the over boundary. Compare database rows, HTTP outcomes and actual received frames, including negative evidence for blocked chat.
