# Step 09 · Contract verification, deployment and walkthrough

[Previous](08-client.md) · [Plan](../../IMPLEMENTATION_PLAN.md) · [Board](../tasks.md) · [Walkthrough](../walkthrough.md)

**Entry** · integrated product, evidence from steps 00–08, an authorized candidate target and explicit knowledge of which capabilities need a real device or provider. Read [operations](../../infra/README.md), [gate registry](../../tests/README.md) and [runner design](../../verification.py.md).

## 09A · Independent contract review

1. Build a black-box suite using literal paths and expected response shapes. Test H01–H10 and W01 with the smallest valid evaluator requests. Test X01–X05 separately. Do not use only the application's own generated client.
2. Start with an anonymous fan, sign up, log in, attempt unauthorized simulation and use an independently seeded admin. Read current match and history, observe a ball, predict, check the board, send approved and rejected chat and ask a grounded and unsupported question.
3. Assert exact required HTTP statuses, error bodies and Retry-After. Exercise omitted and supplied cursors. Inspect the public payload for leaked credentials and data from another user.
4. **Check** emit a route-to-test coverage map for HTTP-3. Exercise lock timing and rate limits on isolated controlled state, followed by an ordinary end-to-end run against the integrated stack.

## 09B · Reproducibility and candidate

- Starting from a fresh checkout, configure documented placeholders, run the one-command stack, migrate, seed and observe a live ball. Restart and verify state. Repeat in the two-node profile.
- Configure continuous checks, disposable test stores and build artifacts. Confirm the candidate origin supports HTTPS and WSS, persistent storage, an always-running scheduler and a working model path. Do not claim a deployment until the user-authorized origin is available.
- **Check** RUN-1 includes sanitized startup logs, CI results, health response, persisted cursor after restart and the deployment revision. Ensure the README does not depend on an undocumented local operation.

## 09C · Release evidence

1. Run `npm run check`, `npm test`, `npm run test:realtime`, browser checks, runner tests and real provider tests. Exercise slow-provider and subscriber-loss cases in isolation.
2. Run the live profile with the assigned public URL. Capture 50 clients, 15-second absence for ten, all suffixes, maximum interval, maximum latency and p99. Retain raw pair counts and clock uncertainty. An inconclusive run requires a corrected rerun.
3. Collect supported-device evidence for each bonus. Prepare the release evidence set for a single revision. Compare revision and coverage across outputs. Never replace a failed public test with a passing local test.
4. **Check** every mandatory gate has independent evidence. Reproduce any discrepancy, correct it at the responsible step and rerun affected checks before promotion. Supply the report for final review.

## 09D · Release documentation

- Update the root README with actual prerequisites, anonymous and admin flows, environment setup, one-command startup, tests, scale profile, live URL, troubleshooting and limitations. Retain the planning index.
- Include the three walkthrough answers from [the defense guide](../walkthrough.md) with measured evidence. Provide representative curl or client examples only after the actual routes are verified. Keep credentials fictional.
- Review the change history for focused commits, migrations and regressions. Attach a final requirement-to-evidence table, distinguishing mandatory, G1/G2 and bonus outcomes. Document what was measured and what remains a capacity hypothesis.
- **Check** a second reviewer can follow the README on a clean environment and reproduce a reconnect without private setup knowledge. Run `python verification.py --profile release --base-url <authorized-origin> --evidence <review-directory>` for the final revision with the review record. Close REL-1 only after reviewing the evidence and documentation together. Keep the resulting report outside the revision it verifies.

## Exit

The release record must identify the revision, URL, run IDs, mandatory outcome, each optional outcome, exceptions and recovery instructions. Never mark an unconfigured provider, missing live origin or untested device as working. If verification changes code or configuration, rerun the affected candidate checks before final sign-off.
