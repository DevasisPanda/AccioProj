# Working agreement for future contributors

This repository is currently a **Markdown-only planning package**. A planning request does not authorize a build. When the user explicitly starts implementation, follow the process below for the assigned scope. A later instruction to build is sufficient. No extra confirmation is needed for routine work within that scope.

## Pick up one work item

1. Read the user's current request, [requirements](docs/requirements.md), [plan](IMPLEMENTATION_PLAN.md) and your row in the [task board](docs/tasks.md). Read the linked step guide and the folder guides it names. Use [the file map](docs/structure.md) for target paths.
2. Identify the current step, task ID, prerequisite evidence, owned paths, supplied inputs, expected outputs and pass criteria. If a dependency is missing, report the exact missing artifact to the coordinator. Work on an independent ready item only if it falls in your assignment.
3. The coordinator owns the task board and assigns one writer per shared file. A task author owns its implementation and tests together. Request a coordinated interface change when another task owns the file. Avoid resetting, cleaning or reverting another contributor's work.
4. Choose the smallest counterexample from [the fixture book](tests/fixtures/README.md). Specify expected values before writing production logic. Implement through the public interface, run the focused check, run adjacent regressions and retain evidence. Do not relabel a missing prerequisite, skipped check or fixture-only result as a pass.
5. Return the [handoff](docs/handoff.md) with exact commands, results, failure details and next dependency. Only the coordinator closes a step after all listed gates have evidence. A fix that changes an earlier contract reopens affected gates.

## Rules that travel with every change

- Keep [the supplied contract](packages/contracts/README.md) stable. Validate at input, derive user identity and permissions on the server, and return only documented public fields. Never require a new header or parameter for a required call.
- A committed row is the source of every ball. Preserve per-match integer `seq` across loops and restarts. Do not use timestamps, legal-ball counts, client clocks, Redis or process counters as the delivery cursor.
- Use one cricket implementation and one delivery write path. Scheduled ticks and the admin action share it. Only the database decides who won a race to predict. Keep model calls, network sends and timers outside the transaction.
- Treat model text, voice transcripts, display names and chat as untrusted data. Evidence must omit secrets, bearer tokens, raw rejected text and personal contact details.
- Keep real PostgreSQL, Redis where required, real sockets and actual browser behaviour in integration gates. Deterministic clocks, random seeds and provider doubles are for controlled tests. Release evidence also requires a real configured provider and live link.
- Do not force-push, publish, spend on external services, use private production data for fixtures or run destructive tests on a public deployment as part of ordinary local development. Keep work within the user's authorization.
- Use clear names, strict TypeScript, parameterized queries, bounded queues and explicit error handling. Write brief comments where timing, cricket rules or a recovery invariant would be easy to break. Avoid speculative abstractions.

## Resolving disagreement

The latest user direction governs scope. For the build, preserve the public problem statement and the attached prompt's more specific compatible requirements. [The decision register](docs/requirements.md) fills only the remaining gaps. Contract examples and test fixtures must agree with those rules. If two sources cannot both be satisfied, record the exact conflict and impact before changing an externally visible contract. A local default can be changed with rationale, updated tests and a coordinated handoff.

## Small-agent assignment template

> Implement only **[task ID and name]** in **[owned paths]** after **[prerequisite evidence]**. Read **[step and module guide]**. Reproduce **[fixture or failure]**. Deliver **[observable result]** and run **[gate IDs and focused commands]**. Keep **[unrelated files]** unchanged. Report the diff, evidence, unresolved risks and next owner using the handoff form.

Never copy assumptions from an example into the required contract. Never claim the entire product works after one task passes.
