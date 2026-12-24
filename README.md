# Krikbuzz Live

Krikbuzz Live is a mobile cricket match centre where fans can follow a continuously simulated match, recover missed deliveries, predict the next over, talk to other fans and ask questions grounded in the scorebook.

See the [release review and prioritized fixes](docs/evidence/release-review.md) and the [AI key setup and usage guide](docs/ai-setup.md). The [implementation evidence](docs/evidence/local.md) records earlier local results. The [verification matrix](tests/README.md) describes the full acceptance criteria.

## Run locally

Prerequisites are Node 22, npm, Python 3.11 and a running Docker engine. Copy `.env.example` into `.env` for a fresh checkout and supply the required private values. Existing local configuration is preserved.

```sh
docker compose up --build -d
```

Open [the local match centre](http://127.0.0.1:8080). The stack applies migrations, creates the demo and starts delivery automatically. To include both upstreams, run `docker compose --profile scale up --build -d` and open [the load-balanced match centre](http://127.0.0.1:8081).

For development on the host, run the data services in Compose and use npm for the application.

```sh
docker compose up -d db redis
npm ci
npm run build
npm run dev
```

Open [the host application](http://localhost:3000). For frontend hot reload, run `npm run web` in another terminal and open [the Vite development server](http://127.0.0.1:5173). The frontend proxies API and WebSocket calls to the backend.

The administrator email and password come from your local `.env`. Use public signup to create a fan.

Configure `LLM_MODE=real`, `LLM_PROVIDER`, `LLM_MODEL` and `LLM_API_KEY` for real model operations. The explicit degraded mode provides deterministic commentary, grounded answers and a limited moderation fallback. VAPID settings enable wicket notifications. Browser speech and push availability depend on the device.

## Start here

| If you are… | Read in this order | First action once implementation is authorized |
| --- | --- | --- |
| Coordinating a build | [Scope and decisions](docs/requirements.md) → [implementation plan](IMPLEMENTATION_PLAN.md) → [task board](docs/tasks.md) | Assign only ready tasks in the earliest unfinished step. |
| Implementing one task | [Agent instructions](AGENTS.md) → assigned task row → linked step guide → relevant folder guide | Write down the test that should fail before the change. |
| Reviewing a change | [Architecture](ARCHITECTURE.md) → [wire contract](packages/contracts/README.md) → [verification matrix](tests/README.md) | Match the work to one observable acceptance check and one failure case. |
| Building the experience | [Design](DESIGN.md) → [browser behaviour](apps/web/README.md) → [step 8](docs/steps/08-client.md) | Use the same fixture on mobile, desktop and offline. |
| Verifying or presenting | [Fixtures](tests/fixtures/README.md) → [verification.py specification](verification.py.md) → [walkthrough](docs/walkthrough.md) | Distinguish deterministic evidence from measured live behaviour. |

## What must hold throughout a match

1. `demo` emits a stored delivery at least once every three seconds, including across innings and repeated matches. Its delivery sequence keeps increasing.
2. Every connected, healthy client receives every new ball in under one second. Reconnecting fans see the missing prefix in order before returning to live updates.
3. A wide changes the team total and locks predictions for that over even if the overs display stays unchanged.
4. One accepted prediction per person, cycle, innings and over earns exactly 10, 3 or 0 points when that over closes.
5. Only approved chat reaches storage or a socket. The sixth attempt inside ten seconds is rate limited.
6. A slow model cannot delay scoring or delivery. Every published number in an answer must be tied to the requested fact in a stored match snapshot.

## Where decisions live

| Question | Authoritative project document |
| --- | --- |
| What comes from each source, and what did we choose? | [Requirements and interpretation register](docs/requirements.md) |
| What goes in each future file? | [Project structure](docs/structure.md) |
| What is sent over HTTP and WebSocket? | [Contract catalogue](packages/contracts/README.md) |
| What is durable and what must be atomic? | [Database design](packages/db/README.md) and [server flows](apps/server/README.md) |
| How are runs, wickets and rankings calculated? | [Cricket rules](packages/cricket/README.md) |
| What happens during a reconnect? | [Realtime protocol](docs/realtime.md) |
| How do model outputs become safe to show? | [AI specification](packages/ai/README.md) and [worker jobs](apps/worker/README.md) |
| How do two processes, secrets and outages work? | [Operations plan](infra/README.md) |
| How do agents exchange evidence? | [Handoff form](docs/handoff.md) |

## Verification

Use `npm run check`, `npm test`, `npm run test:e2e`, `npm run test:runner` and `python verification.py --list`. Build the browser bundle before running end-to-end tests. For a running demo, `npm run test:realtime` measures 50 independent clients and ten reconnects. Set `BASE_URL` to the authorized target. The release profile requires a real provider, live deployment and the evidence described in the [verification guide](verification.py.md).
