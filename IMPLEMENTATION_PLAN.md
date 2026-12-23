# Implementation plan

[Start here](README.md) · [Agent rules](AGENTS.md) · [Task board](docs/tasks.md) · [Gate registry](tests/README.md)

**Status** · planning complete only. No step has implementation evidence. The attached prompt numbers architecture 0 and the nine execution steps 1–9. Preserve that order. Within each step, assign independent work only when the board's prerequisites and file ownership permit it.

## How to execute a step

1. The coordinator reviews the previous step's report and unresolved failures. Use the [requirement register](docs/requirements.md) to distinguish mandatory behaviour, enhancements and chosen defaults.
2. Open the step guide. Assign one board row at a time per writer, including its input documents, allowed paths, acceptance check and named dependencies. A single contributor can also run the entire series sequentially.
3. The author reproduces the problem with a focused failing check, implements the smallest complete behaviour and supplies [handoff evidence](docs/handoff.md). A reviewer checks the actual public behaviour and the negative path. Coordinate root file edits.
4. The coordinator integrates ready changes in dependency order. Re-run the step's gates and regressions from earlier steps. Do not proceed past a failure. Record skipped or blocked work with a precise reason, preserve passing evidence and repair the earliest broken dependency.
5. An enhancement with missing external evidence must remain marked unverified. Never use a bonus success to hide an incomplete mandatory gate. Separate each enhancement's implementation proof from platform-dependent live proof.

## Step index

| Step and guide | Deliverable | Primary gate IDs | Evidence before advancing |
| --- | --- | --- | --- |
| [00 · Foundation](docs/steps/00-foundation.md) | Workspace, validated configuration, shared schemas, test runner shell | BASE-1 | Clean install, type checks, contract examples and runner failure behaviour |
| [01 · Data and cricket](docs/steps/01-data.md) | Schema, migrations and pure cricket engine | DB-1, SCORE-1, SCORE-2 | Reproducible install, constraints, F1 arithmetic and F2 transitions |
| [02 · Identity](docs/steps/02-identity.md) | Health, seed, signup, login and server guards | HTTP-1, AUTH-1, AUTH-2 | Exact responses, duplicate races and rejection before simulation |
| [03 · Live match](docs/steps/03-simulator.md) | Automatic simulator, manual append, snapshots and history | SIM-1, SIM-2, HTTP-2 | No missing seq, maximum cadence and restart evidence |
| [04 · Realtime](docs/steps/04-realtime.md) | Replay-safe rooms, relay, two nodes and load harness | WS-1, WS-2, WS-3, SCALE-1, LOAD-1, LOAD-2 | Wire traces, latency matrix, ten recovered suffixes and two upstreams |
| [05 · Predictions](docs/steps/05-predictions.md) | Admission, settlement, private history and board | PRED-1, PRED-2, PRED-3 | Both lock orders, all nine scoring cells, ordered live board |
| [06 · Chat](docs/steps/06-chat.md) | Shared quota, moderation and real-time approved messages | CHAT-1, CHAT-2, CHAT-3 | Quota boundary, rejected-message absence, approved echo and history |
| [07 · AI](docs/steps/07-ai.md) | Post-dispatch worker, fact sheet, Ask and summaries | AI-1, AI-2, AI-3, AI-4, AI-5 | Correct subject/value, refusal, timeout isolation and provider trace |
| [08 · Client](docs/steps/08-client.md) | Responsive product, accessibility and modular bonuses | UI-1, UI-2, UI-3, BONUS-1, BONUS-2, BONUS-3 | Browser, keyboard, recovery and capability evidence |
| [09 · Release](docs/steps/09-release.md) | Integrated contract tests, public-link verification and walkthrough | HTTP-3, RUN-1, REL-1 plus all previous gates | Fresh install, full rerun, live measurements, known limitations and reproducible docs |

## Suggested assignment order

These batches follow the [task board](docs/tasks.md). Commas indicate separate assignments that can proceed together when the listed paths are disjoint. Arrows indicate evidence handoff. The board's exact dependencies take precedence if a narrower task can start sooner.

| Step | Suggested batches |
| --- | --- |
| 00 | 00A → 00B, 00C → 00D |
| 01 | 01A, 01B → 01C → 01D |
| 02 | 02B → 02A, 02C → 02D |
| 03 | 03A → 03B → 03C, 03D |
| 04 | 04A, 04B → 04C, 04D → 04E |
| 05 | 05A, 05B → 05C → 05D |
| 06 | 06A, 06B → 06C → 06D |
| 07 | 07A, 07B → 07C, 07D, 07E → 07F |
| 08 | 08A, 08B → 08C, 08D, 08G → 08E, 08F, 08H, 08J → 08I → 08K |
| 09 | 09A, 09B → 09C → 09D |

See the [verification design](verification.py.md) for which checks mature in later steps. A successful subset retains its exact scope.

## Integration rules for multiple contributors

- Treat each row in [the board](docs/tasks.md) as a small assignment. The row names the primary writer and target path. In each step, roots and shared startup files have one coordinator. Test writers use a corresponding unique test name.
- A task with no same-step dependencies still needs the previous step's gate. Within a step the coordinator can issue disjoint ready rows together. Reserve a shared file before editing it. Use one integrator to connect registrations and dependency changes.
- Add writer hooks at the proper step. Step 03 owns atomic append and outbox creation. Step 04 activates dispatch and replay. Step 05 adds settlement inside the same transaction. Steps 06 and 07 add async AI paths. Step 08 enables notifications. No unfinished path may return fabricated success.
- Shared data contracts are versioned by reviewed changes, not by agents guessing at each other's code. Update this plan, affected folder guide, schema, consumer and contract test together when a choice changes.
- Maintain a small, reviewable commit per coherent behaviour after build authorization and repository setup. Include tests with the behaviour. Describe what was verified. Keep secrets, generated artifacts and unrelated edits out of commits.
- A test that needs a later capability is explicitly scheduled later. Step 02 proves the real simulation route rejects non-admin requests before the handler. Step 03 proves a successful append. Step 04 proves the generic event relay. Later steps prove the real producers and repeat the load run.

## Critical risks and early signals

| Risk | Earliest useful check | Response |
| --- | --- | --- |
| Illegal delivery incorrectly increments over | F1 prefix assertions at step 01 | Correct reducer, rebuild affected projections, rerun settlements |
| Two writers both append a scheduled tick | Barrier-controlled real DB transactions at step 03 | Lock one match and recheck due time after waiting |
| Lost tail or live overtakes replay | F5 at step 04 | Fix membership order, queue drain and head reconciliation |
| Lock or score race | Two connections racing F3 at step 05 | Move work into the append/prediction transaction with a consistent lock order |
| Abusive text appears or AI slows balls | CHAT-2, AI-1 and live load with delayed provider | Separate request and worker timeouts, block uncertain chat and inspect held locks |
| Browser skips missed balls by replacing its cursor | F8 at step 08 | Restore score and seq together and preserve the older cursor |
| Passing p99 hides one slow fan | LOAD-1 and LOAD-2 | Inspect the full client-by-sequence matrix, count and maximum |
| Live claims depend on unconfigured services | Step 00 configuration inventory, step 09 live report | Show degraded state separately and leave unsupported claims unverified |

## Completion definition

All mandatory behaviour and contract gates pass on the same candidate revision. Step evidence includes the exact deployment target, timing method and any limitations. Good-to-have and bonus results are itemized. The release README supports a fresh setup and answers all three walkthrough questions with measurements where available. A planning file, screenshot of mock data or successful compilation alone cannot close a product gate.
