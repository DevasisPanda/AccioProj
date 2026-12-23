# Step 03 · Always-live demo and match reads

[Previous](02-identity.md) · [Board](../tasks.md) · [Next](04-realtime.md)

**Entry** · identity and seed verified. Read [append transaction](../../packages/db/README.md), [simulation inputs](../../packages/cricket/README.md), [match flows](../../apps/server/README.md) and [H04, H05 and H10](../../packages/contracts/README.md).

## 03A · Generator

- Use a supplied random ticket source. Map the complete ticket range to the documented outcomes. Select players from the versioned roster and derive strike and bowling changes using the reducer. Do not keep a second score counter.
- **Check** enumerate all 100 tickets to prove coverage. Run a fixed seed over multiple innings and verify that no dismissed player bats again, each team uses its own roster and bowling rotation respects limits.

## 03B · Atomic writer

1. Lock the match and determine the next state including rollover. Advance the counter exactly once, produce a validated delivery, store the projection and append the durable ball event.
2. Keep over and innings closure flags available to later settlement and job integrations. At this step write the real outbox record. Future consumers are added in their own steps.
3. **Check** pause between read and write in two transactions and release in opposite orders. Simulate rollback, crash after commit and restart near F2 seq 18. Verify one unique durable event key per delivery and contiguous replay after recovery.

## 03C · Scheduling and administration

- Start the scheduler automatically by default. Keep a database deadline with a two-second target, a single in-flight poll per process and a post-lock due check. Wire guarded H10 to the same writer for one deliberate append.
- **Check** run for at least 60 seconds with normal time and no manual commands. Collect every interval including first healthy startup. Use an isolated shortened match to include over, innings and cycle boundaries. Test two eligible schedulers and a manual request at the same time. Distinguish source counts.
- **Failure drill** stop one instance and confirm the remaining scheduler can continue without reusing seq. Disable automatic ticks only in an isolated controlled test for exact manual count assertions.

## 03D · Reads

- Build a consistent match list with a compact scoreboard, recent rows and open slot. Return every history row after a validated cursor through one captured head. Keyset-page large histories while keeping the required JSON shape.
- **Check** compare H05 to independently inserted records for no since, 0, a middle cursor, current head, future head and cross-cycle F2. Reject negative, fractional, repeated and overflowing values. Include unknown match and long-history cases.

## Exit

Run `python verification.py --step 03`. SIM-1, SIM-2 and HTTP-2 require actual timestamps, sequence ranges, successful admin append and stored event counts. Save evidence that an over boundary and cycle reset do not cause a gap. Hand the relay owner the event shape, ordering key, claim method and immutable replay fields.
