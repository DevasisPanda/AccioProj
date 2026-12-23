# Step 06 · Fan chat and moderation

[Previous](05-predictions.md) · [Board](../tasks.md) · [Next](07-ai.md)

**Entry** · authenticated writes and cross-instance fan-out verified. Read [chat workflow](../../apps/server/README.md), [moderation policy](../../packages/ai/README.md), [H08 and X01](../../packages/contracts/README.md) and [F6–F7](../../tests/fixtures/README.md).

## 06A · Atomic quota

- Reserve one entry for each valid attempt before calling any model. Use one Redis script and a distinct member per reservation even at the same millisecond. Implement the same half-open expiration boundary in the development fallback.
- **Check** F6 at 0, 1, 9,999 and 10,000 ms. Require five successes under concurrent pressure, exact rejection body and header for the sixth. Verify another user has a separate allowance and the same user cannot evade it by switching matches.

## 06B · Moderation adapter

- Implement configured provider selection and bounded structured responses. Start with moderation. Normalize classification input, apply the fast policy, then validate the model's boolean and reason for remaining text. Treat message content as data.
- **Check** obvious block without provider I/O, contextual abuse rejected by a controlled provider, normal negative cricket commentary allowed, invalid schema and unavailable provider handled safely. Use sanitized synthetic cases. Keep the original blocked text out of logs.

## 06C · Message lifecycle

- Authenticate, validate, reserve quota, moderate and only then insert approved content with its outbox record. Echo the final ID in HTTP and the room. Implement newest-N history in chronological display order.
- **Check** 1 and 300 characters accepted when approved, 301, whitespace and non-strings rejected. Validate the user's name comes from the account. Confirm 422 never appears in the DB, WS or history. Include a test in a second match room.

## 06D · Integration and degradation

- Alternate requests through A and B. Count actual provider invocations and ensure rate limits happen first. Observe both WS streams and query the database independently.
- **Check** five rapid benign requests return 201, sixth 429. Use a fresh user for the abuse test. Simulate Redis loss in scale mode and provider timeout. Confirm no unmoderated or over-quota write slips through. Repeat local fallback with identical boundary times.

## Exit

Run `python verification.py --step 06`. CHAT-1 through CHAT-3 require exact response evidence, approved event identity and negative storage evidence. Hand off the provider interface, timeout choices and safe failure categories for the remaining AI tasks.
