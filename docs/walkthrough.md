# Walkthrough, Architecture Diagrams, and Engineering Defense

[Home](../README.md) · [Architecture](../ARCHITECTURE.md) · [Protocol](realtime.md) · [AI](../packages/ai/README.md) · [Final Report](improvements/FINAL_REPORT.md)

## Ten Core System Diagrams

### 1. Overall System Architecture

```mermaid
flowchart LR
  Fan["React PWA & Service Worker"] -->|HTTPS / WSS| Edge["Nginx Edge"]
  Edge --> A["API / WS A"]
  Edge --> B["API / WS B (SCALE_MODE=true)"]
  A -->|Transactions & Reads| DB[("PostgreSQL 16")]
  B -->|Transactions & Reads| DB
  A <-->|Pub/Sub, Quotas & AI Budget| R[("Redis 7")]
  B <-->|Pub/Sub, Quotas & AI Budget| R
  W["Background Worker"] <-->|Leased Jobs & Outbox| DB
  W <-->|Shared AI Budget| R
  A -->|Moderation & Ask| LLM["Configured LLM"]
  B -->|Moderation & Ask| LLM
  W -->|Commentary & Summaries| LLM
  W -->|Wickets (Pinned DNS)| Push["Web Push Provider"]
```

### 2. Ball Persistence and Broadcast

```mermaid
sequenceDiagram
  participant S as Scheduler or Admin
  participant DB as PostgreSQL
  participant Relay as Outbox Relay
  participant Hub as Local & Peer Hubs
  participant Fan as Connected Fans
  participant W as Async Worker
  S->>DB: Lock match row FOR UPDATE & recheck due time
  S->>DB: Append seq, immutable score_after, settle over, insert outbox
  DB-->>S: Commit transaction
  S-->>Relay: Wake relay (also polled every 50 ms)
  Relay->>DB: Claim pending outbox row with lease (SKIP LOCKED)
  Relay->>Hub: Broadcast locally & publish to Redis channel
  Hub-->>Fan: Single-serialized ball event (seq, score, slot)
  Relay->>DB: Mark dispatched & enqueue commentary/summary/push jobs
  W->>DB: Lease job, generate & validate AI output outside TX
  W->>DB: Persist commentary/summary once & insert patch outbox event
  Relay->>Hub: Dispatch commentary patch / innings summary
  Hub-->>Fan: In-place update without advancing delivery cursor
```

### 3. Reconnect Buffer-and-Drain Flow

```mermaid
sequenceDiagram
  participant C as Reconnecting Client (lastApplied=40)
  participant H as RoomHub
  participant DB as PostgreSQL
  participant R as Redis Pub/Sub
  C->>H: Connect /ws?matchId=demo&since=40
  H->>H: Register peer in REPLAYING mode (buffering arrivals)
  H->>DB: Read committed head H=43 & validate since <= H
  par Overlapping live arrivals
    R-->>H: Notifications 43, 45, 44, duplicate 44, commentary patch 42
    H->>H: Queue into bounded pending map (max 512)
  and Ordered DB suffix replay
    H->>DB: Keyset page since=40..43 (contiguity checked)
    H-->>C: Send balls 41, 42, 43 (exact historical snapshots)
  end
  H->>H: Drain pending: fetch missing range 44..45 from DB
  H-->>C: Send 44, 45 once, then patch 42
  H->>H: Synchronous final empty check -> emit synced(45) -> LIVE
  H-->>C: synced(throughSeq=45)
  R-->>H: Ball 46
  H-->>C: Ball 46 once
```

### 4. Prediction Admission and Settlement

```mermaid
sequenceDiagram
  participant F1 as Fan A
  participant F2 as Fan B
  participant S as Scheduler
  participant DB as PostgreSQL
  par Concurrent open-over picks
    F1->>DB: SELECT matches FOR SHARE (does not block Fan B)
    F2->>DB: SELECT matches FOR SHARE
    F1->>DB: INSERT prediction (unique cycle/user/innings/over) -> 201
    F2->>DB: INSERT prediction -> 201
  end
  S->>DB: SELECT matches FOR UPDATE (blocks until FOR SHARE completes)
  S->>DB: Insert first delivery (even wide) -> locks over
  Note over F1,S: Any subsequent pick sees locked slot / ball -> HTTP 409
  S->>DB: On 6th legal ball or innings end: sum total_runs & grade 10/3/0
  S->>DB: Void unstarted future overs on innings end & emit leaderboard outbox
```

### 5. AI Commentary Generation

```mermaid
flowchart TD
  Job["Leased commentary job (match/cycle/innings/seq)"] --> Load["Load frozen single ball & score_after"]
  Load --> Opts["Build 3-4 grounded sentence options (zero invented details)"]
  Opts --> Check{"Budget, headroom & circuit open?"}
  Check -->|No| Fallback["Select deterministic option[0] (source=fallback)"]
  Check -->|Yes| Call["Call configured LLM (2.5s deadline, max 1 retry)"]
  Call --> Valid{"Strict JSON & exact option match?"}
  Valid -->|Yes| Model["Accept selected line (source=model)"]
  Valid -->|No / Timeout| Fallback
  Model --> Save["TX: verify lease, UPDATE balls WHERE commentary IS NULL + outbox"]
  Fallback --> Save
```

### 6. Grounded Ask the Match

```mermaid
flowchart TD
  Q["User Question (EN / HI / Hinglish)"] --> Snap["Repeatable-Read Snapshot Fact Sheet (single cutoff)"]
  Snap --> Scope["Strict Scope Validator (team, player, innings, over, temporal)"]
  Scope -->|Unsupported / Ambiguous / Injection| Refuse["HTTP 200 Refusal (no stats)"]
  Scope -->|Valid| Metric["Metric Classifier (bowling vs batting before general 'runs')"]
  Metric --> Plan["Server-computed Fact IDs & Distinct Sentence Variants"]
  Plan --> Mode{"LLM real mode & budget/circuit healthy?"}
  Mode -->|No| Render0["Render server variant[0]"]
  Mode -->|Yes| LLM["LLM selects intent, exact factIds & variant (3s deadline)"]
  LLM --> Check{"Matches expected intent & exact sorted factIds?"}
  Check -->|Yes| RenderV["Render server variant[chosen] (no model-authored digits)"]
  Check -->|No| Render0
  RenderV --> Out["HTTP 200 {answer}"]
  Render0 --> Out
  Refuse --> Out
```

### 7. Chat Moderation

```mermaid
flowchart TD
  Req["POST /api/matches/:id/chat"] --> Auth["Verify Bearer & Validate 1-300 code points"]
  Auth --> RL["Atomic Redis Sliding Window (5 per 10s, cross-instance)"]
  RL -->|Exhausted| R429["HTTP 429 + Retry-After (no LLM call)"]
  RL -->|Reserved| Local["Normalized/deobfuscated local check"]
  Local -->|Obvious Abuse| R422["HTTP 422 safe reason (no DB row / no WS / no raw log)"]
  Local -->|Otherwise| LLM["Provider JSON classify (2s deadline, reserved headroom)"]
  LLM --> Schema{"Closed {allowed, category} & pair consistent?"}
  Schema -->|Contradictory / Malformed / Timeout| Safe{"Narrow local banter match?"}
  Safe -->|Yes| Save["TX: INSERT chat_messages + outbox -> 201 & WS echo"]
  Safe -->|No| R503["HTTP 503 uncertain (fail closed)"]
  Schema -->|Valid Blocked| R422
  Schema -->|Valid Allowed| Save
```

### 8. Multi-Instance Redis Fan-Out

```mermaid
flowchart TB
  LB["Nginx (:8081)"] --> A["api-a (SCALE_MODE=true)"]
  LB --> B["api-b (SCALE_MODE=true)"]
  DB[("PostgreSQL")] --- A
  DB --- B
  A -->|Commit & Publish| R[("Redis Pub/Sub")]
  B -->|Commit & Publish| R
  R -->|Broadcast| A
  R -->|Broadcast| B
  R -.->|Subscriber Gap Reconnect| Rec["onSubscriberRecovered()"]
  Rec --> Side["reconcileSideEvents(): balls, commentary, chat, board, summaries"]
  Side -.-> DB
```

### 9. Background Worker Processing

```mermaid
flowchart LR
  Outbox["Dispatched ball outbox"] --> Jobs["jobs table (unique job_key)"]
  Jobs --> C1["2x Commentary lanes"]
  Jobs --> S1["1x Summary lane"]
  Jobs --> P1["1x Push lane (4 concurrent, DNS-pinned)"]
  Repair["Bounded 30s repair (last 500 seqs)"] --> Jobs
  Compact["Hourly compaction (dispatched > 24h & commentary done)"] --> Outbox
  P1 --> Retry{"404/410 or permanent URL?"}
  Retry -->|Yes| Revoke["Revoke subscription"]
  Retry -->|Transient / 429 / DNS| Backoff["Retry-After within 60s window"]
```

### 10. Offline Recovery

```mermaid
flowchart TD
  Live["Online Score & Cursor (atomic IDB snapshot)"] --> Coalesce["Coalesced save (400ms debounce / 2s maxWait / pagehide flush)"]
  Coalesce --> SW["Service Worker precaches shell + /theme-init.js (no /api/*)"]
  Live -->|Network Lost| Offline["Reopen offline -> Offline snapshot + last-sync age"]
  Offline -->|Disable writes| RO["Read-only scoreboard, feed & cached charts"]
  Offline -->|Network Restored| Rejoin["WS /ws?matchId=demo&since=<lastApplied>"]
  Rejoin --> Sync["Replay exact suffix -> synced -> Live & refresh side panels"]
```

---

## Defense Question 1 — How does a reconnecting fan receive every missed ball without gaps, duplicates, or ordering problems?

**Answer.** PostgreSQL is the single source of truth for delivery order. Every committed delivery receives a strictly increasing integer `seq` per match (`UNIQUE (match_id, seq)`), preserved across overs, innings, match cycles, and restarts. The browser persists its `lastApplied` cursor atomically alongside its scoreboard snapshot in IndexedDB — commentary, leaderboard, chat, and `synced` frames never advance the delivery cursor.

On reconnect (`/ws?matchId=demo&since=N`), `RoomHub` follows a strict buffer-and-drain state machine:

1. **Buffer first:** The socket joins the room in `REPLAYING` state *before* reading PostgreSQL's high-water mark `H`. All live notifications arriving during replay go into a bounded pending map (512 events max).
2. **Contiguous replay:** `readEvents` keyset-pages `since < seq <= H` (256 rows/page), asserting `seq === lastSentSeq + 1` on every single row across page boundaries (`HistoryIntegrityError` stops incomplete replies — BUG-12 fixed).
3. **Drain & repair:** Any buffered event with `seq <= cursor` is dropped; any gap above `cursor` is backfilled from PostgreSQL before advancing. Non-ball side events (chat, commentary patches, leaderboards, summaries) are emitted with independent deduplication keys so a late commentary patch for an earlier delivery still lands cleanly.
4. **Atomic flip:** In a single synchronous event-loop turn, when the pending queue is empty, the server enqueues `synced(throughSeq)` and transitions the socket to `LIVE`.
5. **Redis interruption recovery:** When a Redis subscriber reconnects after dropping (`onSubscriberRecovered()`), `RoomHub` reconciles both missed balls *and* non-ball side events (`commentary`, `chat`, `leaderboard`, `innings_summary`) directly from PostgreSQL without dropping live sockets or requiring a subsequent delivery.
6. **Cross-instance reconnect:** If Nginx switches a reconnecting fan from `api-a` to `api-b`, the client sends its own `lastApplied` cursor and `api-b` replays from shared PostgreSQL.

## Defense Question 2 — How do you prevent AI from inventing statistics?

**Answer.** The model is never allowed to compute math, invent digits, or speak free-form numbers to users:

1. **Snapshot isolation:** Every Ask call builds a typed fact sheet inside one `REPEATABLE READ READ ONLY` PostgreSQL transaction, fixing a single `throughSeq` cutoff before any network call.
2. **Strict scope & metric validation (BUG-01, BUG-02 fixed):** Before fact selection, the resolver validates teams (rejecting unknown teams like England or team+innings mismatches), players (refusing unknown or ambiguous first/last names like two `Mitchell`s), innings (`0`, `3+`, `fifth`/`5th` refused), bowled overs (refusing unbowled `over 16` at 6.4 overs), and temporal/injection qualifiers. Metrics are classified explicitly *before* entity matching so `"runs conceded by Mitchell Starc"` never returns batting runs.
3. **Shared terminal result logic (BUG-06 fixed):** `getMatchResult(score, oversLimit)` is shared by the scoreboard, Ask, commentary, and innings summaries, preventing post-match `"needs 1 from 0 balls"` errors.
4. **Exact fact-ID verification:** The LLM receives only sanitized facts and may select only `{intent, factIds, variant}`. The server checks that `intent` and the sorted `factIds` set match the independently computed expected plan exactly. Any mismatch, timeout, or malformed output falls back to server-rendered deterministic phrasing.
5. **Closed moderation & commentary:** Moderation (`moderate.ts`) requires a closed `{allowed, category}` enum and rejects contradictory pairs (BUG-03 fixed). Commentary (`commentary.ts`) accepts only an exact match from 3–4 server-constructed templates derived strictly from the single stored delivery. Summaries (`summary.ts`) select 3 distinct verified highlight IDs.
6. **Budgets & transparency:** Shared Redis budgets, reserved interactive headroom, a 5-failure circuit breaker (30 s cooldown), and `GET /api/ai/status` expose honest availability (`AI live` / `Limited AI` / `AI unavailable`) without leaking keys or prompts.

## Defense Question 3 — What breaks first when 100,000 fans connect?

**Measured local baseline (historical revision `9d86801`, 1 loopback proxy, 50 sockets, no real LLM):**
- 2,280 / 2,280 live client-delivery pairs (0 missing, 0 duplicate)
- Latency: median **31 ms**, p95 **64 ms**, p99 **86 ms**, max **218 ms**
- Max ball interval: **2,107 ms**; 10/10 15 s reconnects recovered with 0 gaps and 0 duplicates
- Measured average PostgreSQL outbox JSON payload size (deliveries 1–604): **2,012 bytes/ball**

**Analytical estimates (NOT measured at 100k — clearly separated from measured facts):**

| Bottleneck | Calculation at 100,000 fans (2,012 B/ball, 2 s cadence) | First failure signal |
| --- | --- | --- |
| Outbound bandwidth / egress | ~201 MB per ball burst; ~100 MB/s avg (~800 Mbit/s), **>1.6 Gbit/s** peak to drain in <1 s (excluding TLS/WS framing, chat, commentary, leaderboards) | NIC saturation, rising max/p99 latency past 1 s |
| File descriptors & OS sockets | 100k concurrent TCP/TLS sockets exceed default `ulimit -n` (1,024–65,535) | `EMFILE` / connection refused at proxy/gateway |
| Gateway memory & event-loop | At ~32 KiB/socket state, ~3.05 GiB before Node heap, TLS buffers, and OS overhead | Event-loop lag spike (`hub.getMetrics().eventLoopLagMs`), GC pauses |
| Reconnect storm & DB replay | If 10% (10,000 fans) reconnect after 15 s offline (~7–8 balls each), ~70,000–80,000 row deliveries hit Postgres simultaneously | Pool exhaustion (`max: 12`/node), elevated query latency |
| Prediction burst contention | Many fans submitting right before an over locks | Mitigated by `FOR SHARE` in `submitPrediction`, but high write throughput still competes for WAL/indexes |

**Staged scaling path:**
1. Raise OS file-descriptor limits and tune TCP buffers; run staged local checks with `tests/realtime/capacity.ts` (`100 -> 250 -> 500 -> 1,000`).
2. Keep single serialization per room broadcast (already implemented) and shard WS fan-out across stateless gateway nodes behind L4/L7 load balancers.
3. Coalesce identical suffix reads and cache recent immutable serialized ball frames in Redis (bounded ring/sorted window), falling back to PostgreSQL for older ranges.
4. Separate chat/HTTP/AI workers from hot WS fan-out gateways; use Redis Pub/Sub or a partitioned log keyed by `matchId` if replay-stream retention needs exceed Pub/Sub.
5. Add client reconnect jitter (already implemented: 0.5–5 s exponential backoff with jitter) to dampen network recovery storms.
