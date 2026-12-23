# Specification for the future verification.py

[Home](README.md) · [Gate definitions](tests/README.md) · [Step mapping](IMPLEMENTATION_PLAN.md) · [Task board](docs/tasks.md)

**This document is the design for a future root-level Python file.** There is no Python implementation in this planning handoff. All invocations below are proposed interface examples. Do not interpret them as verification already run.

## Responsibilities

A small Python 3.11+ standard-library orchestrator gives contributors one consistent way to select gates, check prerequisites, invoke the project's existing test suites, aggregate measurements and return a truthful result. Business rules live in the tested modules and independent test oracles. The runner does not implement a second score engine or hide a broken endpoint with simulated responses.

| Future responsibility | Input | Output and failure behaviour |
| --- | --- | --- |
| Read options | Argument list, explicitly permitted environment variables | Validated selection, profile and target. Reject incompatible options before side effects. |
| Resolve plan | Gate registry, step numbers and prerequisite relationships | Ordered distinct gate IDs with owners, suites and prerequisites. Missing gate definitions are errors. |
| Inspect environment | Selected checks, current directory, binaries and configured URLs | Required tools, reachable isolated stores or public origin. Report missing dependencies without printing values. |
| Execute | Fixed command arrays and explicit working directories | Per-suite start, end, timeout, exit status, discovered cases and report path. |
| Collect | Structured test output and verified manual records | Per-gate results, measurements and coverage. Treat missing, malformed or stale reports as incomplete. |
| Evaluate | Suite statuses, timing records, expected counts and required gate set | Overall verdict and exit code. A successful process alone cannot prove all cases ran. |
| Report | Sanitized results, revision and target | Human summary and machine-readable report even on partial failure. |

## CLI agreement

| Option | Meaning |
| --- | --- |
| `--list` | Print step, gate, suite and prerequisites. No network, test execution or writes. |
| `--step 00` through `--step 09` | Select the named step gates. Require preceding evidence for promotion. A focused development run can still diagnose a later step. |
| `--gate WS-2` | Select one gate. Allow repeated flags. Mutually exclusive with step. |
| `--profile local` | Default. Use isolated local services and controlled providers. Never label local-only results as live proof. |
| `--profile scale` | Require two independently identified upstreams, a proxy and shared Redis. |
| `--profile live` | Use an explicitly supplied authorized origin for public smoke, WS load and reconnect only. No fixture writes, admin controls, process manipulation or database introspection. |
| `--profile release` | Compose required local, scale, provider, browser, manual and public measurements for one revision. Require a configured candidate URL. No narrowing to one gate or step. |
| `--base-url <origin>` | Absolute HTTP(S) origin. Derive ws(s) from the same authority. Reject URL credentials, paths beyond root, fragments and queries. Require HTTPS for public proof. |
| `--out <directory>` | Create a fresh run directory beneath the selected output root. Default `artifacts/verification/<run-id>/`. Never overwrite an older report. |
| `--timeout <seconds>` | Positive per-suite deadline. Choose a default high enough for the full realtime protocol, initially 300 s for that suite. |
| `--fail-fast` | Stop launching additional suites after failure. Mark the rest not run and preserve the partial report. |
| `--evidence <directory>` | Import manual or prior phase evidence with matching revision and scope. Reject stale reports for release promotion. |

Without a selector, local runs the available core automated suite for the current build stage. Make the stage explicit in output. Future gates remain unrun until implemented. Scale and live without a selector run their full applicable suites. Invalid combinations return usage error. Never silently drop a selected gate due to missing credentials or unavailable devices.

### Future invocations

| Need | Example |
| --- | --- |
| Find the exact gate | `python verification.py --list` |
| Check pure scoring | `python verification.py --step 01` |
| Debug the replay race | `python verification.py --gate WS-2 --fail-fast` |
| Measure two instances | `python verification.py --profile scale --gate LOAD-1 --gate LOAD-2` |
| Check a deployed candidate | `python verification.py --profile live --base-url https://candidate.example` |
| Gather final evidence | `python verification.py --profile release --base-url https://candidate.example --evidence artifacts/manual` |

The example domain is a placeholder. Future agents must use the actual authorized deployment.

## Registry and processing

- Mirror the [gate table](tests/README.md) with stable IDs. Associate each ID with a suite name, step, case identifiers, environment, timeout and evidence type. Validate that every task maps to a gate and each required gate to at least one observed case.
- The coordinator adds runnable bindings as each step lands. Step 00 registers the whole catalogue as planned. Unimplemented future gates do not block a narrower earlier gate. Selecting an unimplemented gate yields incomplete status.
- Dispatch fixed npm scripts from the project root. Resolve executable names on the host, including Windows. Pass a list of arguments with validated inputs, avoid shell interpolation and use explicit environment forwarding. Run each suite once per requested mode. Test output must identify every selected gate, test count and skip reason.
- Local agents supply a disposable database and Redis namespace. Check the target before mutation. A public target can only receive the safe live profile operations. Never run seed, reset or failure injection against an arbitrary URL.
- Capture stdout and stderr after redaction. Never print bearer values, database URLs, admin passwords, raw provider responses, push endpoints or chat bodies. On timeout or interrupt stop only processes this run started, close clients and flush partial results.
- Validate schema, revision, run ID and time bounds on every report. A fresh self-contained test run supplies current automated results. Manual evidence must name device, feature, observed outcome, operator and candidate revision.
- For realtime evidence re-evaluate attendance, duplicates, gap counts, p99, max, clock uncertainty and the ten reconnect suffixes. Use [the measurement protocol](tests/README.md). Do not trust a single boolean emitted by the load generator.

## Staged evidence and promotion

The unit of evidence is a named test case within a gate, a step and an environment. A step pass covers only its scheduled cases. The release report requires every later extension as well. Do not treat evidence for an earlier subset as a full release pass.

| Gate | First evidence | Additional required evidence |
| --- | --- | --- |
| DB-1 | 01 · install, constraints, rollback, prefix rebuild | 02 · seed twice and collision, 09 · populated upgrade and restart |
| HTTP-1 and AUTH-2 | 02 · health, auth and negative H10 paths | 03 · successful H10 via HTTP-2, 09 · complete independent HTTP-3 suite |
| SCALE-1 | 04 · two upstreams, scheduled writer, replay, ball relay and lost tail | 05 · board, 06 · chat, 07 · commentary and summary, 09 · repeat together |
| LOAD-1 and LOAD-2 | 04 · single and dual local modes | 07 · stalled provider, 09 · same-revision local and public measurements |
| AI-4 | 07 · all four real provider operations | 09 · rerun on the release configuration |
| BONUS-1 to BONUS-3 | 08 · implemented feature, denial, fallback and supported-device checks | 09 · itemized proof on the authorized deployment |
| REL-1 | 09D · completed candidate evidence plus documentation review | Run once the preceding results and independent manual record exist. The gate aggregates them without calling itself. |

A stage run schedules all modes needed for that stage. An explicit environment profile narrows a diagnostic run only, except release which combines all required modes. A phase-appropriate unavailable environment is a visible blocker for that evidence. Continue unrelated work that can be verified. Keep any limited report labelled with the exact scope.

## Output contract

Each run directory contains `report.json`, `summary.md`, one sanitized log per suite and linked evidence. Realtime adds `samples.csv` and `reconnects.json`. Browser and live capability proof may include screenshots and a manual record. Keep the directory outside version control by default.

| Record | Required fields |
| --- | --- |
| Run | `schemaVersion, runId, revision, profile, target, startedAt, finishedAt, requestedGates, status, exitCode, gates, limitations` |
| Gate | `id, step, suite, environment, status, casesExpected, casesObserved, failed, skipped, durationMs, evidencePaths, reason` |
| Live sample | `runId, clientId, matchId, seq, serverTimestamp, receivedAtMs, phase, latencyMs` |
| Reconnect record | `clientId, disconnectedAt, resumedAt, lastApplied, syncHead, expectedSeqs, observedSeqs, gaps, duplicates, outOfOrder` |
| Latency summary | `expectedPairs, observedPairs, uniquePairs, minMs, medianMs, p95Ms, p99Ms, maxMs, worstClient, worstSeq, clockUncertaintyMs, maxBallGapMs` |

Use statuses `pass`, `fail`, `blocked`, `not_run` and `inconclusive`. Show all selected gates even if the first suite fails. Report mandatory, G1/G2 and each bonus separately. A fully requested release with missing enhancement evidence is incomplete even when the mandatory subtotal is green. Never let a failed enhancement erase a verified mandatory result.

| Exit | Condition |
| --- | --- |
| 0 | Every requested check passed with appropriate evidence for its mode |
| 1 | At least one functional assertion or measured threshold failed |
| 2 | Invalid arguments, configuration or missing prerequisites |
| 3 | Incomplete evidence, no tests, stale reports, unimplemented selection or inconclusive timing |
| 4 | Runner fault, process crash without usable report or timeout |
| 130 | User interrupt after safe cleanup |

Preflight configuration errors return 2 before execution. Once started, precedence is interrupt, runner fault, known assertion failure, then incomplete evidence. Save all causes even when one determines the exit code.

## Runner self-test plan

1. A tiny controlled suite reports one pass, then one failure. Confirm deterministic selection, proper exit codes and human-readable output.
2. Exercise an unknown ID, duplicate ID, absent binary, malformed URL, missing report, zero tests, skipped mandatory case, wrong revision and partial timeout.
3. Inject a token-shaped dummy secret into child output. Check logs, summary, filenames and machine report for redaction. Confirm a printed argument cannot become a shell command.
4. Feed the collector 49 clients, a duplicate pair with one missing client, p99 under 1 s with one 1,000 ms sample, an impossible negative latency and a replay gap. Each must prevent a pass.
5. Check local success cannot be reused as live evidence. Simulate a missing manual device record and verify it appears as unverified. Keep the registry validation in CI as new cases are added.
