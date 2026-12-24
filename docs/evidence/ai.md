# AI, cricket and contract implementation handoff

## Assignment

- Contracts and wire validation (00B)
- Pure scoring engine and cycle lifecycle (01B, 01C)
- Seedable weighted delivery generator (03A)
- Moderation adapter (06B)
- Grounded Ask, commentary, summary and durable worker (07A–07E)
- Configured-provider verification (07F) and the push worker portion of 08I

Files are in `packages/contracts/src`, `packages/cricket/src`, `packages/ai/src`, `apps/worker/src`, and the corresponding focused test suites.

## Observed checks

| Command | Evidence | Result |
| --- | --- | --- |
| `vitest run tests/unit/contracts.test.ts tests/unit/cricket.test.ts` | 16 cases covering exact wire fields, normalized auth, integer cursors, Unicode limits, F1, F2, dismissal, over and match transitions, 100-ticket distribution and bowler rotation | 16 passed |
| `vitest run tests/unit/ai.test.ts tests/integration/ai-worker.test.ts` | 8 unit plus 2 real PostgreSQL integration cases. Includes validated and rejected synthetic model replies, refusal rules, approved/blocked banter, and persistent worker recovery | 10 passed |
| `tsc -p tsconfig.json --noEmit` | Strict aggregate typecheck | Passed during focused implementation |
| `eslint packages/contracts/src packages/cricket/src packages/ai/src apps/worker/src tests/unit/contracts.test.ts tests/unit/cricket.test.ts tests/unit/ai.test.ts` | Owned files linted | Passed during focused implementation |
| `npm run test:providers` | AI-4 configuration preflight returned an explicit missing-provider blocker, exit 1, and invoked no configured external provider | Blocked |

The real PostgreSQL worker test used an isolated named fixture and two workers sharing that fixture. An expired job completed on attempt 2. Ten commentary rows and two innings summaries persisted exactly once. Those summaries remained in cycle 1, with closing sequences 7 and 9, after the fixture had already moved into cycle 2. A controlled provider that never resolved received a deadline at 2513 ms, while the real append writer committed the subsequent ball in under 1000 ms and the preceding commentary remained pending. The test cleaned up its synthetic match and related rows.

## Outstanding evidence

- The focused worker timing check measures independent append latency. The full 50-client socket matrix and physical reconnect proof require the integrated realtime gate.
- The provider unit tests use controlled fetch responses. The live provider suite requires actual settings. Running `npm run test:providers` without them raises an explicit AI-4 blocker before making any network request.
- Push job delivery validates approved HTTPS provider hosts, binds the connecting agent to a public DNS answer and records per-wicket attempt state. Device subscription, delivery and notification capability require a live supported browser and configured VAPID settings.
- The deterministic chat fallback accepts narrow benign cricket and greeting phrases and rejects clear abuse. Unclassified messages return unavailable when a real provider is missing.

Report these as scoped implementation and verification evidence. The coordinator owns promotion of shared gates and integrated deployment checks.
