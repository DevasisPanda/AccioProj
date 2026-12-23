# Step 00 · Foundation and public contracts

[Plan](../../IMPLEMENTATION_PLAN.md) · [Board](../tasks.md) · [Next step](01-data.md)

**Entry condition** · begin this step only when the user starts implementation. Read [scope](../requirements.md), [file map](../structure.md), [wire catalogue](../../packages/contracts/README.md), [operations](../../infra/README.md) and [runner design](../../verification.py.md). Keep simulator logic for step 03.

## 00A · Coordinator

1. Inventory the current workspace again. Preserve this planning package and subsequent user work. If version control is part of the authorized build and no repository exists, initialize it before the first implementation commit. Do not publish a remote implicitly.
2. Pin a supported Node runtime and npm toolchain, create the workspaces named in the file map and one lockfile. Establish strict TypeScript settings, dependency direction, linting and test discovery. Add ignore rules before secrets or artifacts appear.
3. Give root commands stable names from the [test matrix](../../tests/README.md). Configure the static checks and real tests for existing capabilities. Future unimplemented scripts must clearly report unavailable functionality.
4. **Check** fresh installation from the lockfile, cross-workspace import resolution and a deliberately invalid type or forbidden browser import. Restore the clean case and record the tool versions.

## 00B · Contracts

1. Define public types, runtime validators and the six discriminated event shapes from the catalogue. Include nullability, safe integer cursors, three bucket literals and the public user projection.
2. Write literal test vectors independently of generated schemas. Include F1 seq 1, an invalid signed cursor, required auth fields, a string seq, a commentary patch and an answer envelope.
3. **Check** the valid wide passes with slot zero. A fractional seq, illegal bucket, missing event type or leaked password hash fails the appropriate validation. Confirm the browser can import public types without a database dependency.

## 00C · Environment

1. Define public vs private variables, defaults and mode-specific startup validation. Prepare the future example environment using placeholders only.
2. Make PostgreSQL and Redis reachable from a local isolated profile with named volumes and readiness checks. Plan distinct test database names. Defer app image readiness until actual listeners exist.
3. **Check** a missing signing secret fails safely, enabled scale mode requires Redis, development fallback is explicit and no secret enters a frontend bundle. Verify store connectivity independently.

## 00D · Verification bootstrap

1. Implement the orchestrator contract for list, selection, prerequisite checks, dispatch, sanitized report generation and status propagation. Keep a registry for all later gates with planned bindings.
2. Add self-tests for missing suites, a failing child, zero discovered cases, timeouts and redaction. Wire BASE-1 to the real foundation checks.
3. **Check** listing performs no network activity, a future unimplemented gate cannot pass and a clean step 00 run includes observed cases.

## Exit

Run `npm run check`, `npm run test:runner` and `python verification.py --step 00` once implemented. Retain the BASE-1 report, pinned versions, workspace graph and configuration inventory. The next owner needs a clean package install and isolated database URL. No live behaviour is claimed here.
