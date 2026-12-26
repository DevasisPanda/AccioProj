# Operations, configuration and failure recovery

[Architecture](../ARCHITECTURE.md) · [Release guide](../docs/steps/09-release.md) · [Verification](../tests/README.md)

## Deployment shapes

| Profile | Processes | When to use |
| --- | --- | --- |
| Local | Nginx serving web assets and proxying one API/WS instance, PostgreSQL, Redis, one worker and a one-shot migration/seed job | Reproducible local demo and integration |
| Local without Redis | One API/WS process, PostgreSQL, worker and explicit in-process limiter and relay | Development only. No G1 claim. |
| Scale | Same origin and storage, A and B API/WS upstreams, Redis, worker, one migration/seed job | Cross-instance fan-out, scheduler and quota checks |
| Live | HTTPS/WSS endpoint, durable storage, always-on compute, real provider, configured push and runtime secrets | External evaluation and supported-device proof |

Proposed future startup is `docker compose up --build` after local configuration. For two nodes use `docker compose --profile scale up --build`. Arrange service profiles or proxy configuration so the second command routes to exactly two upstreams. Keep the legacy `docker-compose up` spelling documented where that frontend is installed. The current handoff contains no Compose file.

### Windows PowerShell `.env` (UTF-8 without BOM)

Docker Compose Bake rejects `.env` files that start with a UTF-8 byte-order mark (BOM). In PowerShell 5.1, `Set-Content -Encoding UTF8` writes a BOM; create or rewrite `.env` without a BOM instead (without overwriting existing credentials):

```powershell
# Copy from .env.example as UTF-8 without BOM (only if .env does not already exist)
if (-not (Test-Path .env)) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $text = [System.IO.File]::ReadAllText((Resolve-Path .env.example), $utf8NoBom)
  [System.IO.File]::WriteAllText((Join-Path (Get-Location) '.env'), $text, $utf8NoBom)
}

# Verify the first 3 bytes are NOT EF BB BF (UTF-8 BOM)
$bytes = [System.IO.File]::ReadAllBytes((Resolve-Path .env))
if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
  Write-Warning "Detected UTF-8 BOM in .env. Strip the BOM or pass `$env:COMPOSE_BAKE='false' for Compose builds."
}
```

If an existing `.env` already has a BOM and you do not want to rewrite it in place, run Compose with `$env:COMPOSE_BAKE = 'false'` in that PowerShell session.

## Environment contract

Names marked prompt preserve the attached instructions. All other names are implementation defaults. Future `.env.example` must contain placeholders and safe public defaults only.

| Name | Consumer | Requirement and failure mode |
| --- | --- | --- |
| `NODE_ENV`, `PORT`, `INSTANCE_ID` | Server, worker as appropriate | Explicit environment, internal server port and distinct diagnostic name per instance |
| `PUBLIC_ORIGIN` | Server and proxy | Exact browser origin for deployed client and WS policy. Derive HTTP/WS paths on the same host. |
| `DATABASE_URL` | Server, worker, migration job | Required private PostgreSQL URL. Fail startup for missing or incompatible schema. |
| `TEST_DATABASE_URL` | Integration suite only | Isolated disposable store. Refuse to reset a live database. |
| `REDIS_URL`, `REDIS_ENABLED` | Server | Enable by default. URL required when enabled. Explicit false allowed only in a single-process development mode. |
| `JWT_SECRET` · prompt | Server | Required high-entropy secret from the environment. Refuse placeholder or weak configured values before listening. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` · prompt | Seed only | Required for initial admin. Never hardcode a default, print credentials or send them to the web bundle. |
| `ENABLE_SIMULATOR` · prompt | Server | True by default. Disable only for controlled isolated runs. Live readiness must flag a stopped demo. |
| `BALL_INTERVAL_MS` | Server | Default 2,000. Validate a positive interval with headroom below 3,000 ms for live deployment. |
| `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL` · prompt | Server and worker | Require complete real provider settings for live AI proof. Explicit degraded local configuration remains identifiable. |
| `LLM_MODE` | Server and worker | Chosen real, degraded or test. Only test may inject controlled provider doubles. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Push worker and public-key distribution | Optional until push is enabled. Only the public key may reach the client. |
| `PUSH_ALLOWED_HOSTS` | Subscription handler and worker | Approved HTTPS push destinations for supported browsers. Deny unrecognized or unsafe destinations. |
| `BASE_URL` | Test clients | Explicit candidate origin for live verification. No credentials in URLs. |

## Startup and routing

1. Start durable stores and wait for readiness. Run a single migration job, then idempotent seed. Give runtime identities only the access needed for their roles. Use separate test stores.
2. Start servers, register event subscriptions and repair loops, then enable scheduler attempts. Start worker polling. A fresh demo must become live without clicking a button. Prevent traffic to an incompatible schema.
3. Serve the compiled web shell and assets at the same origin. Route `/api/` to Express and `/ws` with upgrade headers and query parameters preserved. Keep proxy read timeout longer than heartbeat cycles. Do not buffer a WS stream or cache authenticated responses. Forward trusted scheme and remote address only from known proxies.
4. Provide HTTPS and WSS in production. Avoid sleeping instances while the demo is expected to run. Keep durable PostgreSQL storage across restarts and deployments. Verify the deployed service worker scope, manifest and push subscription behavior on the actual origin.
5. Expose H01 exactly. Keep operational readiness and metrics separate on protected infrastructure. Check latest demo timestamp, DB head consistency, Redis reconnect state and worker age independently.

## Security and privacy review

| Risk | Control and proof |
| --- | --- |
| Account takeover or privilege escalation | Use [server identity policy](../apps/server/README.md), signed expiring tokens and current-role checks. Test mass assignment, old role and tampered tokens. |
| Browser script injection | Render untrusted names, model output and chat as text. Use a restrictive content security policy. Session storage can be read by scripts in the origin. Limit lifetime, avoid unnecessary third-party scripts and clear on sign-out. |
| Unexpected socket origins or oversized input | For browser requests check the exact Origin allowlist. Keep public read-only WS compatible with non-browser test clients that omit Origin. Reject unneeded inbound application messages, bound frames and connections, and monitor closes. See [OWASP WebSocket security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html). |
| Injection through query or model input | Parameterize SQL, validate identifiers and body schemas, keep provider requests separate from commands and require fact references. Verify no raw model responses are executed or rendered as HTML. |
| Arbitrary outbound push destinations | Parse and restrict HTTPS endpoints to supported provider hosts and ports. Reject credentials, redirects and private or local destinations. Enforce DNS and egress policy at connection time, including retries. See [OWASP outbound request guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). |
| Public quota exhaustion | Preserve the exact user-based chat window. Independently bound auth, Ask concurrency, connection setup and repeated heavy histories. Ensure normal 50-client evaluation behind one IP still works. |
| Sensitive evidence or leaks | Keep logs to request ID, route, status, duration, match/seq, instance and failure class. Remove secrets, email, rejected content, subscription values and model prompts. Restrict evidence and backup access. |

## Signals and response

| Signal | Investigate when | First checks |
| --- | --- | --- |
| Demo interval and age | Healthy gap approaches 3 s or head stops | Scheduler enablement, due time, event-loop delay, lock wait and storage latency |
| Commit-to-hub and client latency | p99 rising or any live sample ≥1 s | Original timestamp, clock uncertainty, outbox age, Redis lag, network and buffered bytes |
| Active sockets and memory | Monotonic growth after disconnects | Cleanup, heartbeats, slow readers, queue caps and pending replay pages |
| Room mismatch | Local seq behind DB after reconciliation | Subscriber reconnect, dropped tail, read pool saturation and room repair |
| Prediction writes | Duplicate score or late admission | Unique identity, lock order, closure trigger and transaction rollback |
| Chat status and limiter | Unexpected 429/422/503 counts | Quota member collisions, Redis health, provider schema, timeout and safe fallback |
| Job age and fallback ratio | Missing lines, repeated leases or widespread fallbacks | Worker capacity, provider credentials, budget, timeout, dead-letter alerts |
| Store size and pool wait | Replay slows as history grows | Index use, query plans, long sessions, archive accessibility and backlog |

Avoid labels containing user IDs, raw questions or sequence numbers in high-cardinality metrics. Use sampled sanitized traces for individual deliveries. Alert on observed breaches. A retry does not erase a failed measurement.

## Change and rollback

- CI installs from the lockfile, validates schemas, runs static, unit, isolated integration, contract and browser checks. Run heavier two-node, provider and public measurements on an authorized candidate. Do not expose live credentials to untrusted change runs.
- Prefer additive migrations. Apply compatible columns and readers first. Deploy new writers after compatibility checks. Keep old readers working during rolling restart. Remove old schema only after the rollback window.
- Drain one server at a time. Reconnect fans to the other instance. Roll back application versions first if compatible. Never reseed or truncate a live match to repair a deployment.
- Back up the store and rehearse a restore separately. Reconcile counters and replay derived scores before reopening writes. A restore that would reuse an already published seq requires recovery of the missing durable history before serving that match again.
- Capture an incident timeline, affected match/seq range, observed client impact, corrective action and regression gate. Keep the latest successful live report alongside the new failed one.
