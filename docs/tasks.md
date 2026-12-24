# Task board

[Plan](../IMPLEMENTATION_PLAN.md) · [Assignment form](handoff.md) · [Files](structure.md) · [Gate IDs](../tests/README.md)

This table is also a machine-readable assignment manifest. Each row has six cells. IDs and prerequisites use comma-separated identifiers. A dash means no **additional** dependency within this step. All lower numbered steps must already be accepted. Folder names are relative to the project root. A writer also owns tests named for that task. The coordinator manages status changes and shared files.

States are `planned`, `claimed`, `review`, `passed` and `blocked`. Record the assignee and evidence in the handoff when claiming. Implementation ran in parallel across contracts and cricket, storage and client, verification, and coordination. Rows in review have code or scoped evidence and may still need broader gate checks. Blocked rows have a named external evidence gap. See the [local evidence record](evidence/local.md) for the current checks and limitations.

| ID | Depends | Primary owner and path | Deliverable | Gate | State |
| --- | --- | --- | --- | --- | --- |
| 00A | - | Coordinator · root | Workspaces, lockfile, strict tooling, script names | BASE-1 | passed |
| 00B | 00A | Contracts · packages/contracts | Runtime codecs and literal wire examples | BASE-1 | passed |
| 00C | 00A | Operations · infra | Environment validation, local stores and secret exclusions | BASE-1 | passed |
| 00D | 00B,00C | Test lead · verification.py | Registry, status propagation and check discovery | BASE-1 | passed |
| 01A | - | Storage · packages/db | Tables, constraints and forward migrations | DB-1 | review |
| 01B | - | Scoring · packages/cricket | Delivery reducer and participant accounting | SCORE-1 | passed |
| 01C | 01B | Scoring · packages/cricket | Innings transitions, chase and slot arithmetic | SCORE-2 | passed |
| 01D | 01A,01C | Test lead · tests/integration | Prefix rebuild and rollback proof | DB-1,SCORE-2 | review |
| 02B | - | Identity · apps/server/src/auth | Signup, login and token verification | AUTH-1 | passed |
| 02A | 02B | Storage · packages/db | Idempotent demo, roster and admin seed using the agreed password policy | DB-1,AUTH-1 | passed |
| 02C | 02B | Identity · apps/server/src/auth | Current-role guard and protected simulation entry | AUTH-2 | passed |
| 02D | 02A,02C | Server · apps/server/src/app.ts | Health, error mapping and route integration | HTTP-1 | passed |
| 03A | - | Simulation · packages/cricket | Seedable weighted generator and rotation | SIM-1 | passed |
| 03B | 03A | Server · apps/server/src/matches | Atomic append, snapshots and outbox | SIM-2 | passed |
| 03C | 03B | Server · apps/server/src/matches/scheduler.ts | Due-time polling, boot and manual append | SIM-1,SIM-2 | passed |
| 03D | 03B | Reads · apps/server/src/matches/read.ts | H04 and complete cursor history H05 | HTTP-2 | passed |
| 04A | - | Relay · apps/server/src/realtime/relay.ts | Leased outbox, Redis publish and subscribe | SCALE-1 | passed |
| 04B | - | Socket · apps/server/src/realtime/session.ts | W01 lifecycle, heartbeats and backpressure | WS-1,WS-3 | passed |
| 04C | 04A,04B | Socket · apps/server/src/realtime | Replay, drain, gap repair and ordered room writes | WS-2 | passed |
| 04D | 04A | Operations · infra | Two backend instances with one public origin | SCALE-1 | passed |
| 04E | 04C,04D | Load · tests/realtime | Full latency matrix and reconnect oracle | LOAD-1,LOAD-2 | passed |
| 05A | - | Predictions · apps/server/src/predictions/submit.ts | Locked slot validation and duplicate handling | PRED-1 | passed |
| 05B | - | Scoring · packages/cricket | All bucket and distance cases | PRED-2 | passed |
| 05C | 05B | Server · apps/server/src/predictions/settle.ts | Atomic settlement and voids at close | PRED-2 | passed |
| 05D | 05A,05C | Reads · apps/server/src/predictions | Board, reset event and private history | PRED-3 | passed |
| 06A | - | Chat · apps/server/src/chat/limit.ts | Atomic sliding window and development fallback | CHAT-1 | passed |
| 06B | - | AI · packages/ai | Provider configuration, schema and moderation policy | CHAT-2 | passed |
| 06C | 06A,06B | Chat · apps/server/src/chat/routes.ts | Approved writes and chronological reads | CHAT-2,CHAT-3 | passed |
| 06D | 06C | Test lead · tests/integration | Cross-instance quota and absence checks | CHAT-1,CHAT-3 | passed |
| 07A | - | Worker · apps/worker | Lease lifecycle, retries, dispatch activation | AI-1 | passed |
| 07B | - | Facts · packages/ai/src/facts.ts | Frozen public fact sheet and scoped aggregates | AI-2 | passed |
| 07C | 07A | Commentary · packages/ai/src/commentary.ts | One verified sentence and late patch | AI-1 | passed |
| 07D | 07B | Ask · apps/server/src/ask | Intent validation, deterministic rendering and refusals | AI-2,AI-3 | passed |
| 07E | 07A,07B | Summary · apps/worker/src/jobs/summary.ts | One summary plus three verified highlights | AI-5 | passed |
| 07F | 07C,07D,07E | Test lead · tests/providers | Real provider traces and timeout isolation | AI-4 | blocked |
| 08A | - | Browser · apps/web/src/data | Typed client, socket, cache and cursor store | UI-3 | passed |
| 08B | - | Design · apps/web/src/styles | Responsive shell, tokens, tab and modal primitives | UI-1 | review |
| 08C | 08A,08B | Match UI · apps/web/src/features/score | Header, scorecard, feed, summaries | UI-1,UI-3 | review |
| 08D | 08A,08B | Identity UI · apps/web/src/shell | Auth, session and admin control | UI-2 | review |
| 08E | 08C,08D | Predict UI · apps/web/src/features/predict | Pick, history, settlement and board | UI-2 | review |
| 08F | 08D | Chat UI · apps/web/src/features/chat | Approved stream, notices and cooldown | UI-2 | review |
| 08G | 08A,08B | Ask UI · apps/web/src/features/ask | Suggestions, answers, refusal and retry | UI-2 | review |
| 08H | 08C | Offline · apps/web/src/sw.ts | Manifest, shell cache and saved public score | BONUS-1 | passed |
| 08I | 08D,08H | Push · apps/web/src/features/push.tsx, apps/worker/src/jobs/push.ts | Subscribe, worker delivery and notification lifecycle | BONUS-2 | review |
| 08J | 08G | Voice · apps/web/src/features/ask.tsx | Editable transcript and optional readback | BONUS-3 | review |
| 08K | 08E,08F,08G,08H,08I,08J | Browser QA · tests/e2e | Integrated keyboard, accessibility and recovery checks | UI-1,UI-2,UI-3 | review |
| 09A | - | Contract QA · tests/contract | Independent H01–H10, W01 and X01–X05 calls | HTTP-3 | passed |
| 09B | - | Operations · infra | Clean install, CI and candidate deployment runbook | RUN-1 | review |
| 09C | 09A,09B | Test lead · verification.py | Collect candidate reports and live proof for final review | LOAD-1,LOAD-2,AI-4 | blocked |
| 09D | 09C | Coordinator · README.md | Reproducible evidence and walkthrough | REL-1 | blocked |

## Assignment lookup

Use the two leading digits to find the [step guide](../IMPLEMENTATION_PLAN.md). Every guide gives the input, output and discriminating test for its rows. A primary path names the integration owner. Secondary files explicitly listed by the guide may be reserved with the coordinator. Avoid concurrently modifying the same entry point, style index, migration sequence or provider registry.
