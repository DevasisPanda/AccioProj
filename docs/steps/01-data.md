# Step 01 · Persistence and deterministic cricket

[Previous](00-foundation.md) · [Board](../tasks.md) · [Next](02-identity.md)

**Entry** · BASE-1 passed. Read [database design](../../packages/db/README.md), [cricket rules](../../packages/cricket/README.md) and [F1–F4](../../tests/fixtures/README.md). Keep HTTP, scheduling and provider activity out of the reducer.

## 01A · Migrations

- Translate the table catalogue into ordered migrations, including checks, foreign keys, unique prediction identities, replay index, guarded head counter, outbox and job keys. Mark optional push tables as a later additive migration if deferred to step 08.
- Expose transaction helpers for locking a match, reading a bounded prefix, looking up a slot and inserting related records. Avoid a process-wide mutable match counter.
- **Check** migrate an empty isolated database. Insert valid minimal rows, then reject duplicate match/seq, invalid extras, wrong bucket, repeated prediction tuple and invalid scored status. Demonstrate the same user can pick the same tuple in a new cycle.

## 01B · Delivery accounting

- Establish typed input with participants **before** the ball. Write the F1 expected prefix table into tests first. Implement the pure transition and full fold from the same rules.
- Track legal count separately from balls faced. Update batting, bowling, extras, strike, dismissal and display rates. Preserve origin data. No field depends on wall clock or process order.
- **Check** each F1 prefix, then consecutive wides, no-ball plus boundary, one leg-bye, a completed run on a run-out, no legal deliveries and a dot over. Validate team reconciliation and no bowler wicket for a run-out.

## 01C · Lifecycle

- Add target, chase, overs limit, ten-wicket stop and an explicit indication of end-of-over, end-of-innings and end-of-cycle. Compute the future prediction slot from the resulting state using [server slot rules](../../apps/server/README.md).
- Preserve the closing snapshot until the next delivery. Start a new cycle with fresh rosters and no inherited totals. Keep prior facts available and a match-wide sequence.
- **Check** F2 in both full and incremental mode. Test a last-ball win that closes the over and innings together. Assert one settlement flag, correct required rate and no eleventh wicket.

## 01D · Storage and rebuild agreement

- Persist fixtures into the real schema with a test harness. Rebuild each prefix, compare its expected snapshot to the stored projection and check per-cycle isolation.
- Force a failure after proposed counter update and before commit. Confirm no ball or outbox record escaped, then insert the same next sequence successfully.
- **Check** long keyset reads return rows in order with the intended index. Save the first mismatch on failure, including the seq and expected vs observed totals.

## Exit

Run the targeted unit and integration suites and `python verification.py --step 01`. Gate DB-1 covers migration, rollback and rebuild now. Repeat its seed portion in step 02. SCORE-1 and SCORE-2 require literal expected results. Hand off migration IDs, roster format, match constructor and reducer outcomes.
