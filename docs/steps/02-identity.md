# Step 02 · Health, identity and roles

[Previous](01-data.md) · [Board](../tasks.md) · [Next](03-simulator.md)

**Entry** · database and score gates accepted. Read [H01–H03 and H10](../../packages/contracts/README.md), [server identity rules](../../apps/server/README.md) and [configuration](../../infra/README.md).

Start with 02B so the seed can use the same password policy as signup. The bootstrap entry point supplies the password hash function to the seed routine. Keep server imports out of the database package.

## 02A · Idempotent bootstrap

1. Seed the two 11-player rosters, one live demo and the configured admin. Create the admin through the same password hashing policy as signup. Read credentials from the runtime environment.
2. Detect an existing fan at the administrator email and fail safely. Never promote a public account during seed. Existing authorized admin data and running match state must survive a repeat seed.
3. **Check** run twice, advance synthetic state, run again. Count one demo and admin, 11 players per side, unchanged seq and no plaintext password. Include a deliberate collision test.

## 02B · Authentication

1. Validate the posted fields, normalize identity once, hash with an approved library and insert a fan with an explicit field list. Translate unique email violation to 409.
2. Build the login verifier, generic failure body, safe JWT creation and public self projection. Test malformed values and a password with spaces.
3. **Check** signup is 201 with exactly the expected public identity. Login is 200. Case variants race to one account. Forged role input cannot alter the persisted role. Wrong user and wrong password give the same 401.

## 02C · Guards

- Parse one Bearer token. Verify allowed algorithm, signature, issuer, audience, subject and expiry. Load the current database role. Apply requireAuth then requireRole(admin) on H10 before the append handler.
- Use controlled handler invocation tracking in tests until step 03 provides the real writer. Do not expose a successful placeholder simulation.
- **Check** missing or invalid token 401, fan 403, stale admin grant 403 after role removal and current seeded admin reaches the protected handler once. Assert no append was attempted on rejection.

## 02D · Public listener

- Register health with a bounded DB probe and exact response. Mount auth and guarded route paths. Sanitize errors, add request IDs and verify secrets are not present in logs.
- **Check** through a real listening socket with independently constructed JSON requests. Confirm 200 health with a reachable DB and a safe unavailable response when it is stopped in isolation.

## Exit

Run `python verification.py --step 02` and repeat DB-1 seed checks. Capture AUTH-1, AUTH-2 and HTTP-1 including sanitized negative responses. Provide the next owner with authenticated test account setup instructions, never stored bearer values. Successful simulation is an explicit step 03 gate.
