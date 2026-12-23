# Walkthrough and engineering defense

[Architecture](../ARCHITECTURE.md) · [Protocol](realtime.md) · [AI](../packages/ai/README.md) · [Load test](../tests/README.md)

Use this after implementation. The examples describe a future demonstration and the capacity numbers are estimates.

## 1. How does a reconnecting fan get every missed ball?

**Short answer.** Each committed delivery gets a match-wide sequence. The phone remembers the last delivery it actually applied. When it reconnects, the server starts buffering room traffic before reading the stored suffix. It sends that suffix in order, drains overlapping live traffic once, repairs gaps and switches to live without an asynchronous gap.

**Show it.** Pause a client at seq 40 and let the stored head reach 43. During the replay read inject notifications 43, 45 and 44. The wire must show 41–45 once, followed by sync. Deliver 46 normally. Inspect the frame for 41 and verify its historical score. Show that a late commentary patch for 42 leaves the cursor at 46.

**Follow-up.** Redis is a notification path. A missing final notification is detected by room head reconciliation. Data remains in PostgreSQL across server restarts and demo cycles. A stale phone resumes from its own cursor when changing upstream. Show WS-2, SCALE-1 and the ten suffix comparisons from LOAD-2.

## 2. How do we stop the model inventing stats?

**Short answer.** Compute verified facts in one consistent read and give each fact a subject, scope, unit and ID. Ask the model to select supported references and wording. Validate that selection against the question and render from the original values. Decline anything outside the recorded facts.

**Show it.** In F1 ask for the top scorer. A has 7, while 12 belongs to the team. Return a deliberately wrong model selection containing 12 and show that the server resolves the correct value. Ask about weather and a future result. Show an explicit refusal with no invented stats.

**Follow-up.** Commentary uses a single stored delivery and cannot wait on the ball path. A failed provider yields a verified fallback line. The summary uses the closing innings snapshot even if the next match has started. A deterministic response is useful outage behaviour. Real provider evidence is still required. Show AI-1 through AI-5.

## 3. What breaks first at 100,000 fans?

**Short answer.** The first limit depends on the machine and traffic pattern. For one hot match, test connections, outbound bytes and event-loop delay first. During a network recovery storm, repeated replay reads can become the dominant bottleneck.

### Size the problem before prescribing a fix

| Illustrative assumption | Arithmetic | What to measure |
| --- | --- | --- |
| 100,000 fans, one 2,000-byte ball every 2 s | 200 MB in each burst, 100 MB/s average or 800 Mbit/s before overhead | Actual serialized snapshot size, TLS and framing overhead, egress, per-burst drain time |
| All must receive that burst within 1 s | More than 1.6 Gbit/s aggregate payload throughput during the burst | Peak network capacity and slowest-client latency |
| 100,000 connections with 32 KiB of per-connection state | About 3.05 GiB before process, OS and proxy overhead | Heap, socket buffers, file descriptors and TLS memory per connection |
| 10% reconnect at once after 15 s at 2 s cadence | 10,000 joins requesting about 7–8 rows each, roughly 70,000–80,000 row deliveries | Connection setup rate, query count, pool wait and cache hit rate |

These numbers exclude commentary, leaderboard snapshots, chat, handshakes and retransmissions. A busy chat room can dominate the score stream. Measure actual payloads and traffic. A 50-client result is insufficient to claim 100,000-client capacity.

### Scale in evidence-driven stages

1. Profile file-descriptor limits, memory, event-loop delay, network queues and proxy limits. Ephemeral source ports matter on outbound proxies and load generators with many connections to one destination. A listening server does not allocate a new listening port per user.
2. Serialize each room payload once per gateway and reuse it. Bound sends to slow peers, keep heartbeats and spread connections across gateway instances. Separate the hot fan-out workload from HTTP or AI work if measurements warrant it.
3. Use shared pub/sub for fast propagation and retain durable replay. If distribution needs stronger retained-stream semantics, evaluate a partitioned log keyed by match and measure ordering and lag.
4. Coalesce identical suffix reads, cache recent immutable ball frames in an ordered Redis window and fall back to PostgreSQL for older or incomplete ranges. Keep full cursor reads available. Use bounded pools, keyset pages, staggered client backoff and jitter.
5. Cache static assets at the edge. Cache only suitable public reads with a freshness policy. Keep private history, writes and fast-moving cursors correct. Measure prediction settlement at high fan counts and move expensive leaderboard projection work off the append path only with a design that preserves atomic points.
6. Test in increasing stages with distributed load generators, one hot match, multiple rooms, model delays and a reconnect storm. Recheck every pair, p99, maximum, gaps, database wait and resource headroom at each stage.

## Suggested five-minute demonstration

| Time | What to demonstrate | Proof to have ready |
| --- | --- | --- |
| 0:00–0:45 | Phone layout, live score, actual extras and commentary arriving after a ball | Match endpoint and frame trace |
| 0:45–1:30 | Drop network and rejoin at last applied cursor | History comparison and ten reconnect results |
| 1:30–2:15 | Pick a bucket, duplicate rejection, closure and refreshed leaderboard | F3 lock race, F4 ranking and live event |
| 2:15–3:00 | Fan/admin separation, approved chat, abuse rejection and cooldown | Sanitized H10 and H08 outcomes |
| 3:00–4:00 | Supported Ask, refusal and slow-provider isolation | Captured facts, provider trace and latency report |
| 4:00–5:00 | Offline score, push or voice as verified, then scale discussion | Real device evidence, two upstream IDs and capacity assumptions |

Use a second controlled local match for deterministic edge demonstrations. Keep the public demo running. Clearly identify the environment for every measurement and show limitations alongside the evidence.
