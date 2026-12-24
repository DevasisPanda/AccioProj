# Krikbuzz Live AI setup and usage limits

[Home](../README.md) · [Release review](evidence/release-review.md) · [Provider adapter](../packages/ai/src/provider.ts) · [Configuration](../infra/config.ts) · [Real provider tests](../tests/providers/provider.test.ts)

## Which key to get

**One server-side API key from one model provider covers commentary, Ask, fan chat moderation and innings highlights.** The existing adapter accepts `gemini`, `groq`, `openrouter` or `openai`. Use an existing suitable account if you have one. Each model must handle the adapter's JSON chat requests and meet the app's deadlines.

The reviewed local setup runs in `degraded` mode. That keeps the demo running with deterministic answers, commentary, highlights and limited chat classification. It cannot satisfy the real-provider check AI-4. Production startup requires `real` mode and an HTTPS origin.

| Feature | What you need |
| --- | --- |
| Live match, scoring, predictions, replay and leaderboard | The built-in simulator, PostgreSQL and Redis. No sports feed or external cricket key. |
| Accounts and administration | Existing local JWT signing secret and admin seed credentials. Use separate deployment secrets. |
| Wicket alerts | A VAPID pair and contact subject are already configured locally. Web Push uses the browser subscription. A second messaging API key will not resolve the delivery bug in [the review](evidence/release-review.md#reproduced-defects). |
| Offline scorecard and voice | Browser storage, service worker and supported speech capabilities. The app has no separate speech API key. Check browser support, consent and device permissions. |
| Public demo | An authorized, continuously running HTTPS/WSS deployment with persistent stores and worker. The current localhost URL is only a development target. |

## Recommended first trial

If starting fresh, try [Gemini 3.1 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite). Google documents structured output and low-latency use, and its [OpenAI compatibility endpoint](https://ai.google.dev/gemini-api/docs/openai) matches this adapter's endpoint. This is a candidate. No real model was benchmarked in the local review.

1. Use a dedicated project in [Google AI Studio](https://aistudio.google.com/apikey). Check the project's [active limits](https://ai.google.dev/gemini-api/docs/rate-limits) and usage terms before enabling real traffic. See [key management](https://ai.google.dev/gemini-api/docs/api-key).
2. Edit **only these four entries** in the existing private project-root `.env`. Keep the other database, signing, admin and notification values intact. Replace the empty value after `LLM_API_KEY=` privately. Keep the file out of source control. Use your deployment's secret store for a hosted server. Keep the key out of chat, browser variables, screenshots and build logs.
3. Leave the demo in degraded mode during the first trial. The app reads `LLM_API_KEY`, even if examples in provider documentation use a different name.

```dotenv
LLM_MODE=degraded
LLM_PROVIDER=gemini
LLM_MODEL=gemini-3.1-flash-lite
LLM_API_KEY=
```

## Run a bounded trial

The following PowerShell snippet temporarily enables real calls for the provider test process and restores the previous setting. The running containers keep their existing configuration. Run this from the repository root when a provider key is configured and the calls are authorized. Calls may consume paid quota. Keep other development processes outside this shell during the test.

```powershell
$previousMode = $env:LLM_MODE
try {
    $env:LLM_MODE = 'real'
    npm run test:providers
    if ($LASTEXITCODE -ne 0) { throw 'Provider verification did not pass.' }
} finally {
    $env:LLM_MODE = $previousMode
}
```

The current suite sends one synthetic case per operation. Expect **four passes** with validated model results. The moderation case currently covers allowed banter only. Add a contextual rejection test before accepting the full moderation requirement.

| Operation | Deadline | Evidence to require |
| --- | --- | --- |
| Moderate | 2 s | Validated provider decision, approved banter, contextual abuse blocked, unavailable cases handled safely. |
| Comment | 2.5 s | Valid model selection for the supplied delivery, then a single persisted line. Ball dispatch must continue during timeouts. |
| Ask | 3 s | Verified intent, subject, scope and fact IDs. Unsupported questions receive a refusal. |
| Summarize | 5 s | Exactly three distinct supported highlights linked to the closed innings. |

If the suite reports `BLOCKED AI-4`, check the mode, supported provider ID, exact model ID and key presence. If the request returns a fallback, check model access, JSON compatibility, account limits and elapsed time. A validated model operation and a fallback can produce the same visible sentence. Use sanitized validation evidence. Never print the key or rejected chat.

## Before running continuously

At the configured two-second target, one always-running match can generate about **30 commentary requests/minute, 1,800/hour or 43,200/day**. That is one per delivery shared by all fans. The simulator runs even with zero viewers. Summaries, messages that reach the model for moderation and recognized Ask questions consume additional quota. Manual deliveries can increase traffic. Actual costs depend on token usage and the provider plan.

- Set appropriate provider usage controls. Check requests and tokens per minute and per day. A plan limited to 30 requests/minute leaves no headroom at the nominal pace. Measure actual token usage before estimating cost.
- Add a shared application budget and per-operation counters across API processes and the worker. Limit public Ask fairly, protect moderation capacity, and stop repeated provider calls during quota failures. Keep storing and broadcasting every ball. Record every fallback and retry.
- Review what outbound requests contain. Moderation receives candidate chat. Ask can include user questions, match facts and the public top five with names and user IDs. Minimize identifiers and inform fans before using real data. Use synthetic cases for tests.
- Address the grounding and moderation defects in the [release review](evidence/release-review.md). A provider key cannot repair the question resolver or the validation policy.

After those checks, set `LLM_MODE=real` privately and recreate the API and worker processes that read the environment. For the two-node **local** stack use `docker compose --profile scale up -d --wait`. For the single-node local stack use `docker compose up -d --wait`. Confirm the API and worker both use the intended mode, then verify model-backed commentary, chat, Ask and a closed-innings summary. Repeat the 50-client test with provider load.

To end a local trial, restore `LLM_MODE=degraded` and repeat the appropriate Compose command. Remove the local key if no longer needed. For production, use a tested deployment rollback or stop paid traffic through the provider and follow the incident runbook. Production configuration rejects degraded startup.
