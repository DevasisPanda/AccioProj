# Durable background work

[AI rules](../../packages/ai/README.md) · [Outbox transaction](../../packages/db/README.md) · [Deployment](../../infra/README.md)

## Work lifecycle

1. A committed ball outbox record is the durable precursor. After handing it to the hub, the relay transaction inserts runnable jobs with stable keys. Reprocessing the same event is safe. Historical replay never enqueues work.
2. Poll ready rows in small bounded batches. Atomically move each to running with a unique lease token and finite expiry. Release database connections before model or push calls. Allow expired leases to be reclaimed.
3. Fetch the immutable input using the job's match, cycle, innings and seq. Validate it still exists. Missing historical data is an integrity error, not a reason to substitute the latest match.
4. Apply operation-specific timeout, validate, then use the deterministic fallback where specified. Keep commentary capacity available while long summaries or fan notifications run.
5. In a short transaction verify the lease token is still current and write the result, mark the job done and insert the outgoing event together. If the result already exists, finish without overwriting it. An expired worker may not publish over a newer one.
6. On transient storage errors retry with bounded backoff. Record sanitized failure codes. After repeated infrastructure failures alert and retain replayable work. On startup reconcile balls whose relay handoff is confirmed with missing results and jobs. Let the relay handle undispatched balls before activating any commentary. Do not generate push notifications for old history during this repair.

## Job definitions

| Kind and stable key | Inputs | Success and duplicate handling |
| --- | --- | --- |
| `commentary/{match}/{seq}` | One stored delivery and its score_after | Set commentary only when null. Record model/fallback source. Emit one commentary event referencing seq. |
| `summary/{match}/{cycle}/{innings}` | Closed innings through its exact last seq | Insert unique summary and three highlights. Publish innings_summary with original scope. |
| `push/{match}/{seq}` | Fresh committed wicket and opted-in active subscriptions | Create per-subscription delivery records. Use a notification tag derived from match and seq. Never send for historical replay. |

## Wicket push

A user explicitly opts in after authentication. Bind the subscription to match and user. Use configured VAPID keys and the approved push client under the [outbound policy](../../infra/README.md). Check revocation again at send time. Notifications contain public match facts and a same-origin deep link only. Use a short freshness window, initially 60 seconds. Do not notify an account for an event that predates its subscription.

Honor provider retry delays within the freshness window. Retire subscriptions on permanent expiry such as 404/410. Transient errors use bounded retries. A crash after external delivery but before recording success may duplicate an attempt. Use the stable tag in the service worker and deduplicate by event key. Document the distinction between one stored intent and best-effort external delivery.

## Recovery tests

- Kill a worker after claiming work, then after writing but before acknowledging completion. Recover via lease expiry or committed state. Expect one final line and one summary, without extra rows.
- Hold provider calls for 5 seconds. Continue normal WS load, verify timeouts and a nonempty commentary line for each committed test ball.
- Finish an old summary during the next cycle. Observe that its scope and stored facts remain unchanged.
- Run two workers on the same candidate row. Only the current lease can commit. Track queue age, failure count, retry count and degraded responses per job type.
