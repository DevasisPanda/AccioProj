# Krikbuzz Live — Performance Tracking

[Roadmap](ROADMAP.md) · [Execution Status](EXECUTION_STATUS.md) · [Final Report](FINAL_REPORT.md)

## Historical Baseline (`9d86801`, `127.0.0.1:8081`, 50 clients)

- Expected/received client-delivery pairs: **2,280 / 2,280** (0 missing, 0 duplicate)
- Latency: median **31 ms**, p95 **64 ms**, p99 **86 ms**, max **218 ms**
- Max ball interval: **2,107 ms**
- Reconnects: **10 / 10** (15 s offline, 0 gaps, 0 duplicates)

## Optimization Status

| ID | Area | Optimization | Status |
| --- | --- | --- | --- |
| PERF-01 | Realtime | Non-ball event recovery after Redis subscriber gap (`onSubscriberRecovered` + `reconcileSideEvents`) | Implemented; PG/Redis test ready (`redis-recovery.test.ts`) |
| PERF-02 | Realtime | `RoomHub` backpressure/socket/event-loop-lag metrics + relay lag metrics + `/api/ops/status` | Implemented & compiled |
| PERF-03 | History | Streaming integrity-checked H05 under backpressure + additive `/balls/page` keyset pagination | Verified (unit `9/9`); PG test ready |
| PERF-04 | Predictions | `FOR SHARE` match lock in `submitPrediction` (parallel picks, preserves F3 conflict with `FOR UPDATE`) | Implemented; race test ready (`prediction-race.test.ts`) |
| PERF-05 | Worker | Bounded 500-seq repair scan + hourly dispatched-outbox compaction + 5 operational indexes + batched push (4 concurrent) | Implemented; migration `0001_operational_indexes.sql` ready |
| PERF-06 | Browser | Coalesced IndexedDB writes (400 ms / 2 s / flush on hide) + 80-item commentary windowing | Verified (build + Playwright) |
| PERF-07 | Scale | `X-Krikbuzz-Instance` upstream identity check in `load.ts` + standalone `tests/realtime/capacity.ts` (100/250/500/1000) | Implemented; live run blocked pending Docker |
