# Project skeleton and file ownership

[Home](../README.md) · [Task board](tasks.md)

Only Markdown guides exist in the physical folders today. The tree below names **future** artifacts for work assignment. Names in braces are sibling files. A folder owner may split internals later while keeping its interface and task scope stable.

```text
AccioProject/
  package.json                       npm workspaces, scripts and engine policy
  package-lock.json                  one lockfile, one dependency owner
  tsconfig.base.json                 strict TS defaults
  eslint.config.js                   workspace lint rules
  .gitignore                         exclude secrets, dependencies, test artifacts
  .env.example                       public keys and placeholders only
  docker-compose.yml                 single node and scale profile
  verification.py                    thin phase and release orchestrator
  .github/workflows/ci.yml           proposed CI entry point
  apps/
    server/
      src/
        main.ts                      config, HTTP listener, shutdown
        app.ts                       route assembly and error mapping
        auth/{handlers,token,guards}.ts
        matches/{read,append,scheduler,simulate}.ts
        realtime/{hub,session,replay,relay,repair}.ts
        predictions/{submit,settle,board,history}.ts
        chat/{routes,limit}.ts
        ask/route.ts
        push/subscriptions.ts
    worker/
      src/
        main.ts                      polling, leases and draining
        jobs/{commentary,summary,push}.ts
    web/
      index.html
      public/{manifest.json,icons/}
      src/
        main.tsx
        shell/{MatchCentre,ErrorBoundary,AuthDrawer}.tsx
        data/{http,socket,matchStore,offlineStore,session}.ts
        features/{score,feed,predict,board,chat,ask,admin}/
        styles/{primitives,semantic,components,index}.css
        capabilities/{push,voice}.ts
        sw.ts                        compiled as same-origin service worker
  packages/
    contracts/src/{http,events,models,errors,index}.ts
    cricket/src/{scorecard,delivery,innings,simulate,prediction,index}.ts
    db/
      src/{schema,connection,transactions,queries,outbox,jobs,seed}.ts
      migrations/                    ordered Drizzle migrations
    ai/src/{provider,moderate,facts,ask,commentary,summary,validate,index}.ts
  infra/
    {server,web,worker}.Dockerfile
    nginx/{single,scale}.conf
    health/                          operational probes if needed
  tests/
    fixtures/                        rosters, deliveries, model replies, clocks
    unit/                            pure functions, reducers and policies
    integration/                     real stores and concurrent writes
    contract/                        HTTP and WS against a listening server
    realtime/                        50-client probe, race controls, Redis loss
    e2e/                             browser workflows, accessibility and offline
    providers/                       opt-in real model checks
    runner/                          verification.py behaviour
  docs/                              decisions, steps, review records, walkthrough
  artifacts/                         generated evidence, excluded from version control
```

Each future TypeScript workspace gets a package manifest, local TypeScript configuration and one public entry point where appropriate. Step 00 owns these shared files. Application-specific files appear in their owning step. Avoid placeholder routes that return success before their behaviour exists.

## Import rules

| Path | May depend on | Must stay out |
| --- | --- | --- |
| `packages/contracts` | Validation library, plain wire types and codecs | Database rows, filesystem state, Node-only secrets |
| `packages/cricket` | Pure data types, supplied randomness for simulating deliveries | HTTP, ORM, model providers, realtime transports |
| `packages/db` | Drizzle, PostgreSQL driver, application value types | UI rendering, model calls, socket writes |
| `packages/ai` | Typed fact inputs, provider SDKs and validators, pure cricket projections | Direct writes, arbitrary model-generated database queries, browser imports |
| `apps/server` | Contracts, cricket, database, AI, Express, ws and Redis | Worker process internals, browser code |
| `apps/worker` | Database job functions, AI, contracts, cricket, push adapter | HTTP route internals and room membership |
| `apps/web` | Public contracts, browser platform and UI dependencies | Database clients, model keys, signing secrets, server modules |
| `tests` | Public interfaces, test-only fixtures, external clients | Hidden production bypasses or reusing implementation output as expected values |

## Integration ownership

- The coordinator serializes changes to the root lockfile, workspace manifest, CI, task board, verification registry and shared route registration. Each feature owner supplies the required registration diff with their handoff.
- One migration author assigns the next migration number. Other tasks describe required columns and fixtures before development. Once shared, repair a migration with a new forward change.
- Treat a changed event as a contract change. Land the schema, fixture, producer, replay path, browser reducer and backwards-compatibility tests together.
- Shared worker and server initialization must be callable from tests with controlled dependencies, with no background work on module import. Actual startup must still start the enabled demo automatically.
