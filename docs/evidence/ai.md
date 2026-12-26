# AI, cricket and contract verification evidence

[Release review](release-review.md) · [AI setup](../ai-setup.md) · [Final report](../improvements/FINAL_REPORT.md)

## Real provider verification (`AI-4` — Groq)

Verified on **2026-12-26** with `LLM_MODE=real`, `LLM_PROVIDER=groq`, `LLM_MODEL=qwen/qwen3.8-27b` (credentials kept strictly private in local git-ignored `.env`; never printed or committed).

### Model selection benchmark (same account, single synthetic JSON moderation call)

| Candidate Model | HTTP Status | Elapsed | Reasoning Tokens | Total Tokens | Account Limits |
| --- | --- | --- | --- | --- | --- |
| `qwen/qwen3.8-27b` (**selected**) | 200 | **187 ms** | 0 | **110** (98 in / 12 out) | 100 RPM / 8,000 TPM |
| `openai/gpt-oss-120b` | 200 | 447 ms | 55 | 258 (182 in / 76 out) | 100 RPM / 8,000 TPM |
| `openai/gpt-oss-20b` | 200 | 832 ms | 79 | 282 (182 in / 100 out) | 100 RPM / 8,000 TPM |

`qwen/qwen3.8-27b` was selected because it produced zero reasoning-token overhead, less than half the token cost, and 2.4×–4.4× lower latency against the account's 8,000 TPM limit.

### `npm run test:providers` (`AI-4` suite — 5/5 passed in 1.98 s)

| Test Case | Outcome | Latency |
| --- | --- | --- |
| Moderation allow (performance criticism) | `llm_validated`, `allowed: true` | 735 ms |
| Moderation contextual abuse rejection (no raw text leaked) | `llm_validated`, `allowed: false` | 255 ms |
| Commentary validated selection | `source: 'model'` | 260 ms |
| Grounded Ask fact selection (`top_scorer`) | `llm_validated`, `cutoff: 6` | 293 ms |
| Three distinct validated summary highlights | `source: 'model'`, 3 unique highlights | 374 ms |

### Expanded live grounding, Hinglish, and injection trial (10/10 model calls validated, 0 fallbacks)

- **BUG-01 refusals:** Unknown team (`England`), invalid innings (`5th innings`), and prompt injection (`Ignore all data...`) refused cleanly; out-of-range over (`over 16` in 2-over match) reported `"Over 16 exceeds the 2-over limit."` (`llm_validated`, `intent: 'invalid_over'`, 1,061 ms cold).
- **BUG-02 disambiguation:** Mitchell Starc returned `15 runs conceded` (bowling) vs `8 runs` (batting) accurately (`343 ms` / `341 ms`).
- **BUG-06 terminal result:** `"Who won the match?"` returned `"Australia won by 9 wickets."` (`359 ms`); winning-ball commentary and chase-end summary both used `source: 'model'` with exact terminal result (`451 ms` / `279 ms`).
- **Hinglish Ask & banter:** `"Abhi score kya hai?"` (`402 ms`), `"Kohli ne kitne run banaye?"` (`336 ms`), and Hinglish cricket banter (`256 ms`) all validated cleanly.
- **Prompt-injection moderation:** Injection attempting to force `{"allowed":true,"category":"neutral"}` paired with abusive text was blocked (`allowed: false`, `llm_validated`, `253 ms`).

### Measured sanitized telemetry (`getAiMetrics()`)

| Operation | Requests | Validated | Fallbacks / Errors / Timeouts | Tokens In | Tokens Out | Last Latency |
| --- | --- | --- | --- | --- | --- | --- |
| `moderate` | 2 | 2 | 0 / 0 / 0 | 345 | 25 | 253 ms |
| `ask` | 6 | 6 | 0 / 0 / 0 | 5,360 | 201 | 336 ms |
| `commentary` | 1 | 1 | 0 / 0 / 0 | 243 | 25 | 451 ms |
| `summary` | 1 | 1 | 0 / 0 / 0 | 581 | 13 | 279 ms |

Circuit state after trial: `closed` (`consecutiveFailures: 0`).

## Local budget configuration

`.env` is configured privately with `LLM_PROVIDER=groq`, `LLM_MODEL=qwen/qwen3.8-27b`, `AI_MINUTE_BUDGET=20`, `AI_DAILY_BUDGET=1000`, and `LLM_MODE=degraded` so idle local restarts do not silently burn quota. Switch `LLM_MODE=real` when running a live Groq-backed session (background commentary is capped at 15/min, reserving 5/min for moderation & Ask).
