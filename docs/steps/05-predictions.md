# Step 05 · Predictions, settlement and leaderboard

[Previous](04-realtime.md) · [Board](../tasks.md) · [Next](06-chat.md)

**Entry** · the hub and append pipeline work. Read [server prediction policy](../../apps/server/README.md), [scoring matrix](../../packages/cricket/README.md), [H06, H07 and X02](../../packages/contracts/README.md) and [F1–F4](../../tests/fixtures/README.md).

## 05A · Admission

1. Parse the authenticated body and reject invalid types, innings, over bounds and buckets. Derive the active eligible slot under the same match lock as append. Evaluate an optional cycle guard and verify zero existing balls for that over.
2. Insert once and translate the precise uniqueness conflict. Keep the two 409 error strings distinct. Disallow arbitrary later overs.
3. **Check** F3, a prediction before the first ever delivery, a wide that locks the first over, a no-ball opening a later over, an innings change, an old browser tuple and the new cycle's initial offer. Two independent users can both pick.

## 05B · Point calculation

- Implement a pure total-to-bucket function and a bucket-distance score. Use tested integer totals and reject invalid buckets.
- **Check** totals 0, 5, 6, 10, 11 and 23 plus every cell in the 3 × 3 matrix. F1 must land at 12 including extras even though the batters total 9.

## 05C · Settlement

- Reserve the append integration file with the coordinator. Invoke settlement within the same transaction on over close or earlier innings end. Include the closing delivery, update only pending rows and void unreachable later picks.
- Store the board revision/event with the append. A new cycle creates an empty board revision. Avoid sending a score update from an uncommitted transaction.
- **Check** rollback after writing points, retry settlement, a sixth-ball chase, a partial over and a previously accepted next over that is never played. Compare points, scored timestamps and event counts.

## 05D · Board and history

- Implement the shared ranking query and public projection. Use the same values for H07 and the leaderboard event. Deliver X02 only for the current signed-in user, including void and pending results.
- **Check** F4 order exactly. Verify a tie on points and exact hits, then equal earliest times. Compare both upstreams and HTTP. No emails or another user's private history. Confirm current-cycle reset and previous-cycle personal history.

## Exit

Run `python verification.py --step 05` and rerun the append/replay regressions. Attach PRED-1 through PRED-3 with independent transaction interleavings, nine scores and the final rank list. The UI owner needs a sample open slot, both rejection bodies and a settlement event tied to a real closing seq.
