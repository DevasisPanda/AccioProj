# AI, cricket and contract verification evidence

[Release review](release-review.md) · [AI setup](../ai-setup.md) · [Final report](../improvements/FINAL_REPORT.md)

## Real provider verification (`AI-4` — Groq)

Verified on **2026-12-26** with `LLM_MODE=real`, `LLM_PROVIDER=groq`, `LLM_MODEL=qwen/qwen3.8-27b` (credentials kept strictly private in local git-ignored `.env`; never printed or committed).

### Model selection benchmark (same account, single synthetic JSON moderation call)

| Candidate Model | HTTP Status | Elapsed | Reasoning Tokens | Total Tokens | Account Limits |
| --- | --- | --- | --- | --- | --- |
| `qwen/qwen3.8-27b` (**selected**) | 200 | **187 ms** | 0 | **110** (98 in / 12 out) | 100 RPD / 8,000 TPM |
| `openai/gpt-oss-120b` | 200 | 447 ms | 55 | 258 (182 in / 76 out) | 100 RPD / 8,000 TPM |
| `openai/gpt-oss-20b` | 200 | 832 ms | 79 | 282 (182 in / 100 out) | 100 RPD / 8,000 TPM |

`qwen/qwen3.8-27b` was selected because it produced zero reasoning-token overhead, less than half the token cost, and 2.4×–4.4× lower latency against the account's 8,000 TPM limit.

> **Account limit correction:** Live response headers confirmed `x-ratelimit-limit-requests: 100` is a **daily** cap (RPD), not per minute (`x-ratelimit-remaining-requests: 60`, `x-ratelimit-reset-requests: 9h36m0s` — 40% of 24 hours). Token limit `x-ratelimit-limit-tokens: 8000` is per minute (`x-ratelimit-remaining-tokens: 7981`, `x-ratelimit-reset-tokens: 142ms`).

### `npm run test:providers` (`AI-4` suite — latest rerun 5/5 passed in 1.49 s post-compaction)

| Test Case | Outcome | Latest Latency (Prior) |
| --- | --- | --- |
| Moderation allow (performance criticism) | `llm_validated`, `allowed: true` | 469 ms (735 ms) |
| Moderation contextual abuse rejection (no raw text leaked) | `llm_validated`, `allowed: false` | 206 ms (255 ms) |
| Commentary validated selection | `source: 'model'` | 179 ms (260 ms) |
| Grounded Ask fact selection (`top_scorer`) | `llm_validated`, `cutoff: 6` | 356 ms (293 ms) |
| Three distinct validated summary highlights | `source: 'model'`, 3 unique highlights | 238 ms (374 ms) |

### 20-over stress audit & prompt-compaction fixes

Auditing a full synthetic 20-over T20 match (`11,088` bytes / ~2,772 est. tokens) against live Groq caught and fixed **three real defects**:

1. **Broken UI chase chip #1 (`packages/ai/src/ask.ts`):** `"What is the target and required rate?"` was previously refused because `/\band\b/` blocked all compound questions. Added narrow `SAFE_CHASE_COMPOUND` allowlist + `wantsTarget && wantsRate` handler (while still refusing `"Top scorer and weather?"` and extra `and` clauses).
2. **Broken UI chase chip #2 (`packages/ai/src/ask.ts`):** `"How many balls remain?"` was refused because the regex matched `balls? remaining|balls? left` but not `remain`. Fixed to `balls? remain(?:ing)?|balls? left`. All 6 UI suggestion chips across innings 1, active chase, and completed match now resolve cleanly.
3. **Oversized outbound LLM payloads (`packages/ai/src/ask.ts`, `packages/ai/src/summary.ts`):** Full `MatchFacts` JSON was previously sent to Groq, leaking unnecessary `leaderboard[].userId` values and burning 2,184 input tokens per 20-over summary.

| Operation (20-over match) | Before | After | Reduction |
| --- | --- | --- | --- |
| `ask` (`"What is the target and required rate?"`) | Refused (`0` requests; full ~11 KB sheet on other Ask calls) | Validated, **240 in / 55 out** (no `userId`s sent) | Compact match metadata only |
| `summary` (20-over innings 1) | **2,184 in**, 1,168 ms | **304 in / 13 out**, 216–464 ms | **−86.1% input tokens (7.2× smaller)** |

### Measured burst `429` & circuit-breaker behavior

During rapid back-to-back calls inside the 20-over audit (with `req-rem: 60` and `tok-rem: 7262`), Groq returned `HTTP 429` (`code: rate_limit_exceeded`, `retry-after: 6`). The runtime behaved safely:
- `moderate` returned `null` (fail-closed HTTP 503 for non-locally-verified text) rather than silently allowing unmoderated text.
- After 5 consecutive failures, the circuit breaker opened (`circuitOpen: true`, `getAiStatus()` → `unavailable` / `"AI temporarily unavailable"`), throttling subsequent commentary calls with zero HTTP traffic and returning deterministic grounded commentary.
- Checks post-fix: `npm run check` passed (0 errors), `npm run test:unit` passed (**73/73**, 8 files), `npm run test:providers` passed (**5/5**, 1.49 s).

### Expanded live grounding, Hinglish, and injection trial (initial run, 10/10 model calls validated, 0 fallbacks)

- **BUG-01 refusals:** Unknown team (`England`), invalid innings (`5th innings`), and prompt injection (`Ignore all data...`) refused cleanly; out-of-range over (`over 16` in 2-over match) reported `"Over 16 exceeds the 2-over limit."` (`llm_validated`, `intent: 'invalid_over'`, 1,061 ms cold).
- **BUG-02 disambiguation:** Mitchell Starc returned `15 runs conceded` (bowling) vs `8 runs` (batting) accurately (`343 ms` / `341 ms`).
- **BUG-06 terminal result:** `"Who won the match?"` returned `"Australia won by 9 wickets."` (`359 ms`); winning-ball commentary and chase-end summary both used `source: 'model'` with exact terminal result (`451 ms` / `279 ms`).
- **Hinglish Ask & banter:** `"Abhi score kya hai?"` (`402 ms`), `"Kohli ne kitne run banaye?"` (`336 ms`), and Hinglish cricket banter (`256 ms`) all validated cleanly.
- **Prompt-injection moderation:** Injection attempting to force `{"allowed":true,"category":"neutral"}` paired with abusive text was blocked (`allowed: false`, `llm_validated`, `253 ms`).

### Measured sanitized telemetry (`getAiMetrics()`, initial 10-call trial)

| Operation | Requests | Validated | Fallbacks / Errors / Timeouts | Tokens In | Tokens Out | Last Latency |
| --- | --- | --- | --- | --- | --- | --- |
| `moderate` | 2 | 2 | 0 / 0 / 0 | 345 | 25 | 253 ms |
| `ask` | 6 | 6 | 0 / 0 / 0 | 5,360 | 201 | 336 ms |
| `commentary` | 1 | 1 | 0 / 0 / 0 | 243 | 25 | 451 ms |
| `summary` | 1 | 1 | 0 / 0 / 0 | 581 | 13 | 279 ms |

Circuit state after trial: `closed` (`consecutiveFailures: 0`).

## Local budget configuration & known trade-offs

`.env` is configured privately with `LLM_PROVIDER=groq`, `LLM_MODEL=qwen/qwen3.8-27b`, `AI_MINUTE_BUDGET=20`, `AI_DAILY_BUDGET=1000`, and `LLM_MODE=degraded` so idle local restarts do not silently burn quota. Switch `LLM_MODE=real` when running a live Groq-backed session (background commentary is capped at 15/min, reserving 5/min for moderation & Ask).

**Known limitations before calling the live integration production-perfect:**
1. **Free-tier quota mismatch:** With `100 RPD` on this Groq account for `qwen/qwen3.8-27b`, `AI_DAILY_BUDGET=1000` is higher than the provider cap; continuous 2 s simulation would exhaust 100 requests in minutes unless `AI_DAILY_BUDGET` is lowered (e.g., `<= 90` with `AI_MINUTE_BUDGET=4`) or a higher-tier Groq plan is used.
2. **Circuit/budget ordering (`packages/ai/src/provider.ts`):** `consumeBudget` runs before `isCircuitOpen`, so rejected `circuit_open` calls still decrement budget slots during an outage.
3. **429 pacing (`packages/ai/src/provider.ts`):** Retries use a 100–150 ms backoff instead of honoring `Retry-After`, do not log sanitized numeric HTTP status codes in `llm_unavailable`, and do not cancel `!response.ok` bodies.
4. **Per-instance circuit breaker:** Budget windows are shared via Redis (`createRedisBudgetAdapter`), whereas circuit-breaker state and `hasBudgetCapacity` sync checks remain in-process per Node worker/server instance.
5. **Conservative grounding & moderation:** `ask.ts` refuses free-form questions outside its deterministic intent catalogue (zero hallucination guarantee at the cost of narrower recall), and `moderate.ts` sends non-locally-blocked benign chat messages to Groq to catch contextual/veiled abuse (increasing call volume).
6. **Live Docker stack pending:** Full HTTP + PostgreSQL + Redis + Worker + 50-client realtime verification under `LLM_MODE=real` has not yet been run while Docker Desktop is stopped.
