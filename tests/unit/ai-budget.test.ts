import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRedisBudgetAdapter,
  getAiMetrics,
  getAiStatus,
  moderate,
  commentBall,
  providerJson,
  refreshAiBudgetStatus,
  resetAiState,
  setSharedBudgetAdapter,
  type AiConfig,
  type RedisEvalClient,
  type SharedBudgetAdapter,
} from '@krikbuzz/ai';

const realConfig: AiConfig = {
  llmMode: 'real',
  llmProvider: 'openai',
  llmApiKey: 'synthetic-key',
  llmModel: 'synthetic-model',
  aiDailyBudget: 100,
  aiMinuteBudget: 4,
};

const wideBall = {
  strikerName: 'A', nonStrikerName: 'B', bowlerName: 'Z',
  runsOffBat: 0, extrasRuns: 1, extrasType: 'wide' as const, isWicket: false,
  wicketType: null, dismissedBatter: null, overNumber: 1, ballInOver: 0,
};

const wideScore = { runs: 1, wickets: 0, overs: '0.0' };

function okJsonResponse(payload: unknown, usage?: { prompt_tokens: number; completion_tokens: number }) {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(payload) } }],
    ...(usage ? { usage } : {}),
  }), { headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  resetAiState();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetAiState();
});

describe('AI budgets, headroom, circuit breaker, retries, and status', () => {
  it('AI-1 enforces per-minute budget and reserves headroom for interactive moderation', async () => {
    const fetchMock = vi.fn(async () => okJsonResponse(
      { allowed: true, category: 'harmless_banter' },
      { prompt_tokens: 12, completion_tokens: 6 },
    ));
    vi.stubGlobal('fetch', fetchMock);

    // aiMinuteBudget = 4 -> background capped at 3 (1 slot reserved for interactive moderation)
    for (let i = 0; i < 3; i++) {
      await providerJson(realConfig, 'commentary', 'Pick', { i });
    }
    const fourthBackground = await providerJson(realConfig, 'commentary', 'Pick', { i: 3 });
    expect(fourthBackground).toBeNull();

    // Moderation can still consume the reserved interactive slot
    const modResult = await moderate('Contextual safe banter', realConfig);
    expect(modResult?.allowed).toBe(true);

    // Now the full minute budget (4) is exhausted
    const fifth = await providerJson(realConfig, 'moderate', 'Check', { i: 4 });
    expect(fifth).toBeNull();

    const metrics = getAiMetrics();
    expect(metrics.operations.commentary.throttled).toBe(1);
    expect(metrics.operations.commentary.tokensIn).toBe(36);
    expect(metrics.operations.commentary.tokensOut).toBe(18);
    expect(metrics.operations.moderate.validated).toBe(1);
    expect(metrics.operations.moderate.throttled).toBe(1);
    expect(getAiStatus(realConfig).status).toBe('limited');
  });

  it('AI-1 AI-2 enforces daily budget and supports pluggable shared budget adapter', async () => {
    const dailyConfig: AiConfig = { ...realConfig, aiDailyBudget: 2, aiMinuteBudget: 10 };
    const fetchMock = vi.fn(async () => okJsonResponse({ allowed: true, category: 'greeting' }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await providerJson(dailyConfig, 'moderate', 'Check', { n: 1 })).not.toBeNull();
    expect(await providerJson(dailyConfig, 'moderate', 'Check', { n: 2 })).not.toBeNull();
    expect(await providerJson(dailyConfig, 'moderate', 'Check', { n: 3 })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getAiMetrics().operations.moderate.throttled).toBe(1);

    const adapter: SharedBudgetAdapter = {
      consume: vi.fn(() => ({ allowed: false, reason: 'daily_budget' as const })),
    };
    setSharedBudgetAdapter(adapter);
    expect(await providerJson(realConfig, 'ask', 'Pick', { n: 4 })).toBeNull();
    expect(adapter.consume).toHaveBeenCalledOnce();
    expect(getAiMetrics().operations.ask.throttled).toBe(1);
  });

  it('AI-1 opens circuit breaker after 5 consecutive failures and recovers via half-open probe', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T15:00:00Z'));

    const failConfig: AiConfig = { ...realConfig, aiMinuteBudget: 50, aiDailyBudget: 50 };
    // Return 400 (non-retryable) so each call counts cleanly as one failure
    const fetchMock = vi.fn(async () => new Response('bad request', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);

    for (let i = 0; i < 5; i++) {
      expect(await providerJson(failConfig, 'commentary', 'Pick', { i })).toBeNull();
    }
    expect(getAiMetrics().circuitOpen).toBe(true);
    expect(getAiStatus(failConfig)).toMatchObject({ mode: 'real', status: 'unavailable', circuitOpen: true });

    // While open, fetch is NOT invoked
    const callsBeforeOpen = fetchMock.mock.calls.length;
    expect(await providerJson(failConfig, 'commentary', 'Pick', { blocked: true })).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsBeforeOpen);

    // After 30s cooldown, half-open allows one probe and closes on success
    vi.advanceTimersByTime(30_000);
    fetchMock.mockImplementationOnce(async () => okJsonResponse({ commentary: 'Z sends down a wide to A.' }));
    const probe = await commentBall(wideBall, wideScore, failConfig);
    expect(probe.source).toBe('model');
    expect(getAiMetrics().circuitOpen).toBe(false);
    expect(getAiStatus(failConfig)).toMatchObject({ mode: 'real', status: 'available', circuitOpen: false });
  });

  it('AI-1 retries once on transient 503 error and records retry count', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(okJsonResponse({ commentary: 'Z sends down a wide to A.' }));
    vi.stubGlobal('fetch', fetchMock);

    const retryConfig: AiConfig = { ...realConfig, aiMinuteBudget: 20, aiDailyBudget: 20 };
    const result = await commentBall(wideBall, wideScore, retryConfig);
    expect(result).toEqual({ commentary: 'Z sends down a wide to A.', source: 'model' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getAiMetrics().operations.commentary.retries).toBe(1);
    expect(getAiMetrics().operations.commentary.validated).toBe(1);
  });

  it('AI-1 caps retries at one on repeated 429 errors and allows only a single concurrent half-open probe', async () => {
    const fetchMock = vi.fn(async () => new Response('rate limited', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);

    const retryConfig: AiConfig = { ...realConfig, aiMinuteBudget: 50, aiDailyBudget: 50 };
    expect(await providerJson(retryConfig, 'commentary', 'Pick', { i: 1 })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getAiMetrics().operations.commentary.retries).toBe(1);
    expect(getAiMetrics().operations.commentary.errors).toBe(1);

    // Open circuit with 5 non-retryable failures, advance cooldown, then send 2 concurrent probes
    resetAiState();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T15:00:00Z'));
    const failFetch = vi.fn(async () => new Response('bad request', { status: 400 }));
    vi.stubGlobal('fetch', failFetch);
    for (let i = 0; i < 5; i += 1) {
      await providerJson(retryConfig, 'commentary', 'Pick', { i });
    }
    expect(getAiMetrics().circuitOpen).toBe(true);

    vi.advanceTimersByTime(30_000);
    let resolveProbe!: (resp: Response) => void;
    const probeFetch = vi.fn(() => new Promise<Response>((resolve) => {
      resolveProbe = resolve;
    }));
    vi.stubGlobal('fetch', probeFetch);

    const firstProbe = providerJson(retryConfig, 'commentary', 'Pick', { probe: 1 });
    const secondConcurrent = await providerJson(retryConfig, 'commentary', 'Pick', { probe: 2 });
    expect(secondConcurrent).toBeNull();
    expect(probeFetch).toHaveBeenCalledTimes(1);

    resolveProbe(okJsonResponse({ commentary: 'Z sends down a wide to A.' }));
    expect(await firstProbe).toEqual({ commentary: 'Z sends down a wide to A.' });
    expect(getAiMetrics().circuitOpen).toBe(false);
  });

  it('AI-3 returns clean degraded and test statuses without exposing secrets', () => {
    expect(getAiStatus({ llmMode: 'degraded' })).toEqual({
      mode: 'degraded', status: 'limited', label: 'Fallback mode', circuitOpen: false,
    });
    expect(getAiStatus({ llmMode: 'test' })).toEqual({
      mode: 'test', status: 'available', label: 'Test mode', circuitOpen: false,
    });
    expect(getAiStatus({ llmMode: 'real' })).toEqual({
      mode: 'real', status: 'unavailable', label: 'AI not configured', circuitOpen: false,
    });
    const serialized = JSON.stringify(getAiMetrics());
    expect(serialized).not.toContain('synthetic-key');
  });

  it('AI-1 creates a Redis-backed shared budget adapter with safe in-process fallback', async () => {
    const evalFn = vi.fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('Redis down'));
    const adapter = createRedisBudgetAdapter({ eval: evalFn }, 'krikbuzz:test:budget');
    const limits = { dailyBudget: 10, minuteBudget: 4 };
    expect(await adapter.consume('ask', 'interactive', limits, 1000)).toEqual({ allowed: true });
    expect(await adapter.consume('commentary', 'background', limits, 1000)).toEqual({ allowed: false, reason: 'reserved_headroom' });
    expect(await adapter.consume('ask', 'interactive', limits, 1000)).toEqual({ allowed: false, reason: 'minute_budget' });
    expect(await adapter.consume('ask', 'interactive', limits, 1000)).toEqual({ allowed: false, reason: 'daily_budget' });
    expect(await adapter.consume('moderate', 'interactive', limits, 1000)).toEqual({ allowed: true });
    expect(evalFn).toHaveBeenCalledTimes(5);
  });

  it('AI-2 caps parallel Ask calls at 6 while keeping 2 interactive slots reserved for moderation', async () => {
    const generousConfig: AiConfig = { ...realConfig, aiDailyBudget: 100, aiMinuteBudget: 100 };
    let askInFlight = 0;
    let peakAskInFlight = 0;
    let modInFlight = 0;
    let peakTotalInteractive = 0;
    const pendingAskResolvers: Array<() => void> = [];
    const pendingModResolvers: Array<() => void> = [];

    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: string }> };
      const isMod = body.messages?.[0]?.content?.startsWith('MOD:');
      if (isMod) {
        modInFlight += 1;
        peakTotalInteractive = Math.max(peakTotalInteractive, askInFlight + modInFlight);
        await new Promise<void>((resolve) => { pendingModResolvers.push(resolve); });
        modInFlight -= 1;
        return okJsonResponse({ allowed: true, category: 'greeting' });
      }
      askInFlight += 1;
      peakAskInFlight = Math.max(peakAskInFlight, askInFlight);
      peakTotalInteractive = Math.max(peakTotalInteractive, askInFlight + modInFlight);
      await new Promise<void>((resolve) => { pendingAskResolvers.push(resolve); });
      askInFlight -= 1;
      return okJsonResponse({ answer: 'ok' });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Fire 16 Ask calls synchronously together (even before any await settles).
    const askPromises = Array.from({ length: 16 }, (_, i) => providerJson(generousConfig, 'ask', 'ASK: Pick', { i }));
    await Promise.resolve();
    await vi.waitFor(() => {
      expect(pendingAskResolvers).toHaveLength(6);
    });
    expect(peakAskInFlight).toBe(6);

    // While all 6 Ask calls are held, 2 concurrent moderate calls still acquire slots.
    const mod1 = providerJson(generousConfig, 'moderate', 'MOD: Check', { m: 1 });
    const mod2 = providerJson(generousConfig, 'moderate', 'MOD: Check', { m: 2 });
    const mod3 = providerJson(generousConfig, 'moderate', 'MOD: Check', { m: 3 });
    await vi.waitFor(() => {
      expect(pendingModResolvers).toHaveLength(2);
    });
    expect(await mod3).toBeNull();
    expect(peakTotalInteractive).toBe(8);

    // Release all in-flight calls and verify slots are released cleanly.
    for (const resolve of pendingAskResolvers) resolve();
    for (const resolve of pendingModResolvers) resolve();
    const askResults = await Promise.all(askPromises);
    expect(askResults.filter((r) => r !== null)).toHaveLength(6);
    expect(askResults.filter((r) => r === null)).toHaveLength(10);
    expect(await mod1).toEqual({ allowed: true, category: 'greeting' });
    expect(await mod2).toEqual({ allowed: true, category: 'greeting' });
    expect(fetchMock).toHaveBeenCalledTimes(8);
    expect(getAiMetrics().operations.ask.throttled).toBe(10);
    expect(getAiMetrics().operations.moderate.throttled).toBe(1);

    // Next Ask call succeeds after slots are released.
    const followUp = providerJson(generousConfig, 'ask', 'ASK: Follow-up', { i: 99 });
    await vi.waitFor(() => {
      expect(pendingAskResolvers).toHaveLength(7);
    });
    pendingAskResolvers[6]!();
    expect(await followUp).toEqual({ answer: 'ok' });
  });

  it('AI-1 caps parallel background calls at 4 and releases slots on failure', async () => {
    const generousConfig: AiConfig = { ...realConfig, aiDailyBudget: 100, aiMinuteBudget: 100 };
    let bgInFlight = 0;
    let peakBgInFlight = 0;
    const resolvers: Array<() => void> = [];

    const fetchMock = vi.fn(async () => {
      bgInFlight += 1;
      peakBgInFlight = Math.max(peakBgInFlight, bgInFlight);
      await new Promise<void>((resolve) => { resolvers.push(resolve); });
      bgInFlight -= 1;
      return new Response('server error', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const bgPromises = Array.from({ length: 10 }, (_, i) => providerJson(
      generousConfig,
      i % 2 === 0 ? 'commentary' : 'summary',
      'BG: Pick',
      { i },
    ));
    await vi.waitFor(() => {
      expect(resolvers).toHaveLength(4);
    });
    expect(peakBgInFlight).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Keep resolving attempts so all 4 exit via failure and release slots.
    const done = Promise.all(bgPromises);
    while (fetchMock.mock.calls.length < 8) {
      while (resolvers.length > 0) {
        resolvers.shift()!();
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    while (resolvers.length > 0) resolvers.shift()!();
    await done;

    // Slots must be fully released after errors.
    const recoverFetch = vi.fn(async () => okJsonResponse({ commentary: 'recovered' }));
    vi.stubGlobal('fetch', recoverFetch);
    expect(await providerJson(generousConfig, 'commentary', 'BG: Recover', {})).toEqual({ commentary: 'recovered' });
    expect(recoverFetch).toHaveBeenCalledTimes(1);
    const metrics = getAiMetrics();
    expect(metrics.operations.commentary.throttled + metrics.operations.summary.throttled).toBe(6);
  });

  it('AI-1 does not debit budget when circuit is open and releases half-open probe slot on budget denial or error', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T15:00:00Z'));

    const consumeMock = vi.fn<SharedBudgetAdapter['consume']>(() => ({ allowed: true }));
    setSharedBudgetAdapter({ consume: consumeMock });

    const cfg: AiConfig = { ...realConfig, aiDailyBudget: 50, aiMinuteBudget: 50 };
    const failFetch = vi.fn(async () => new Response('bad request', { status: 400 }));
    vi.stubGlobal('fetch', failFetch);

    for (let i = 0; i < 5; i += 1) {
      expect(await providerJson(cfg, 'commentary', 'Pick', { i })).toBeNull();
    }
    expect(getAiMetrics().circuitOpen).toBe(true);
    expect(consumeMock).toHaveBeenCalledTimes(5);

    // Circuit open rejection must spend 0 quota units.
    expect(await providerJson(cfg, 'ask', 'Pick', { blocked: true })).toBeNull();
    expect(consumeMock).toHaveBeenCalledTimes(5);
    expect(failFetch).toHaveBeenCalledTimes(5);

    // Cooldown elapsed: half-open probe denied by budget must release probe slot.
    vi.advanceTimersByTime(30_000);
    consumeMock.mockReturnValueOnce({ allowed: false, reason: 'minute_budget' });
    expect(await providerJson(cfg, 'commentary', 'Probe', { attempt: 1 })).toBeNull();
    expect(consumeMock).toHaveBeenCalledTimes(6);
    expect(failFetch).toHaveBeenCalledTimes(5);

    // Half-open probe where consume throws must also release probe slot.
    consumeMock.mockRejectedValueOnce(new Error('budget unavailable'));
    await expect(providerJson(cfg, 'commentary', 'Probe', { attempt: 2 })).rejects.toThrow('budget unavailable');
    expect(failFetch).toHaveBeenCalledTimes(5);

    // Subsequent probe acquires the released slot and closes the circuit on success.
    consumeMock.mockReturnValueOnce({ allowed: true });
    vi.stubGlobal('fetch', vi.fn(async () => okJsonResponse({ commentary: 'probe ok' })));
    expect(await providerJson(cfg, 'commentary', 'Probe', { attempt: 3 })).toEqual({ commentary: 'probe ok' });
    expect(getAiMetrics().circuitOpen).toBe(false);
    expect(getAiMetrics().circuitState).toBe('closed');
  });

  it('AI-1 stops after 1 fetch on 429 Retry-After: 30 with budget=1, cancels body, and logs sanitized status', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cancelSpy = vi.fn(async () => {});
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('secret provider error body'));
        controller.close();
      },
      cancel: cancelSpy,
    });
    const fetchMock = vi.fn(async () => new Response(stream, {
      status: 429,
      headers: { 'Retry-After': '30' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const oneShotConfig: AiConfig = { ...realConfig, aiDailyBudget: 1, aiMinuteBudget: 1 };
    const started = Date.now();
    const result = await providerJson(oneShotConfig, 'ask', 'Pick', { q: 'score' });
    const elapsed = Date.now() - started;

    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(500);
    expect(cancelSpy).toHaveBeenCalled();

    const warnPayload = JSON.stringify(warnSpy.mock.calls);
    expect(warnSpy).toHaveBeenCalledWith('llm_unavailable', expect.objectContaining({
      operation: 'ask',
      reason: 'provider_error',
      status: 429,
    }));
    expect(warnPayload).not.toContain('secret provider error body');
    expect(warnPayload).not.toContain('synthetic-key');
    expect(warnPayload).not.toContain('api.openai.com');
    warnSpy.mockRestore();
  });

  it('AI-1 charges retry attempts against budget and skips retry when budget is 1', async () => {
    const consumeMock = vi.fn<SharedBudgetAdapter['consume']>()
      .mockReturnValueOnce({ allowed: true })
      .mockReturnValueOnce({ allowed: true });
    setSharedBudgetAdapter({ consume: consumeMock });

    const retryFetch = vi.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(okJsonResponse({ commentary: 'retry ok' }));
    vi.stubGlobal('fetch', retryFetch);

    const retryConfig: AiConfig = { ...realConfig, aiDailyBudget: 20, aiMinuteBudget: 20 };
    expect(await providerJson(retryConfig, 'commentary', 'Pick', { i: 1 })).toEqual({ commentary: 'retry ok' });
    expect(consumeMock).toHaveBeenCalledTimes(2);
    expect(retryFetch).toHaveBeenCalledTimes(2);
    expect(getAiMetrics().operations.commentary.retries).toBe(1);

    // With in-process minute=1, daily=1 and retryable 503 (no Retry-After), retry is skipped.
    resetAiState();
    const oneBudgetConfig: AiConfig = { ...realConfig, aiDailyBudget: 1, aiMinuteBudget: 1 };
    const singleFetch = vi.fn(async () => new Response('busy', { status: 503 }));
    vi.stubGlobal('fetch', singleFetch);

    expect(await providerJson(oneBudgetConfig, 'ask', 'Pick', { i: 2 })).toBeNull();
    expect(singleFetch).toHaveBeenCalledTimes(1);
    expect(getAiMetrics().operations.ask.retries).toBe(0);
    expect(getAiMetrics().operations.ask.throttled).toBe(1);
  });

  it('AI-1 respects HTTP-date Retry-After when within deadline and skips when beyond deadline', async () => {
    vi.useFakeTimers();
    const baseMs = Date.parse('2026-12-26T16:00:00.000Z');
    vi.setSystemTime(baseMs);

    const retryConfig: AiConfig = { ...realConfig, aiDailyBudget: 10, aiMinuteBudget: 10 };
    const soonDate = new Date(baseMs + 1000).toUTCString();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('wait', { status: 429, headers: { 'Retry-After': soonDate } }))
      .mockResolvedValueOnce(okJsonResponse({ answer: 'after wait' }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = providerJson(retryConfig, 'ask', 'Pick', { i: 1 });
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    // Should still be waiting for the 1000ms Retry-After delay at +500ms.
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(550);
    expect(await pending).toEqual({ answer: 'after wait' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getAiMetrics().operations.ask.retries).toBe(1);

    // HTTP-date 30s ahead exceeds the 3000ms Ask deadline -> 1 fetch, zero sleep.
    const farDate = new Date(baseMs + 31_000).toUTCString();
    const farFetch = vi.fn(async () => new Response('wait long', { status: 429, headers: { 'Retry-After': farDate } }));
    vi.stubGlobal('fetch', farFetch);

    const started = Date.now();
    expect(await providerJson(retryConfig, 'ask', 'Pick', { i: 2 })).toBeNull();
    expect(Date.now() - started).toBe(0);
    expect(farFetch).toHaveBeenCalledTimes(1);
  });

  it('AI-3 reflects Redis budget exhaustion in getAiStatus with zero extra requests and recovers after window expiry', async () => {
    vi.useFakeTimers();
    const baseMs = Date.parse('2026-12-26T16:00:00.000Z');
    vi.setSystemTime(baseMs);

    // Fake Redis supporting both 5-tuple eval (matching REDIS_BUDGET_SCRIPT) and read-only zcount/zrangebyscore.
    const sets = new Map<string, Array<{ score: number; member: string }>>();
    const readKey = (key: string) => sets.get(key) ?? [];
    const pruneKey = (key: string, cutoff: number) => {
      const kept = readKey(key).filter((entry) => entry.score > cutoff);
      sets.set(key, kept);
      return kept;
    };
    const evalFn = vi.fn<RedisEvalClient['eval']>(async (_script, _numKeys, ...args) => {
      const minKey = String(args[0]);
      const dayKey = String(args[1]);
      const now = Number(args[2]);
      if (args.length === 3) {
        const minEntries = readKey(minKey).filter((e) => e.score > now - 60_000);
        const dayEntries = readKey(dayKey).filter((e) => e.score > now - 86_400_000);
        const minReset = minEntries[0] ? minEntries[0].score + 60_000 : now + 60_000;
        const dayReset = dayEntries[0] ? dayEntries[0].score + 86_400_000 : now + 86_400_000;
        return [minEntries.length, dayEntries.length, minReset, dayReset];
      }
      const minuteLimit = Number(args[3]);
      const dailyLimit = Number(args[4]);
      const minuteCap = Number(args[5]);
      const dailyCap = Number(args[6]);
      const member = String(args[7]);
      const minEntries = pruneKey(minKey, now - 60_000);
      const dayEntries = pruneKey(dayKey, now - 86_400_000);
      const minReset = minEntries[0] ? minEntries[0].score + 60_000 : now + 60_000;
      const dayReset = dayEntries[0] ? dayEntries[0].score + 86_400_000 : now + 86_400_000;
      if (dayEntries.length >= dailyLimit) return [1, minReset, dayReset, minEntries.length, dayEntries.length];
      if (minEntries.length >= minuteLimit) return [2, minReset, dayReset, minEntries.length, dayEntries.length];
      if (dayEntries.length >= dailyCap || minEntries.length >= minuteCap) {
        return [3, minReset, dayReset, minEntries.length, dayEntries.length];
      }
      minEntries.push({ score: now, member });
      dayEntries.push({ score: now, member });
      return [0, minEntries[0]!.score + 60_000, dayEntries[0]!.score + 86_400_000, minEntries.length, dayEntries.length];
    });
    const zcountFn = vi.fn<NonNullable<RedisEvalClient['zcount']>>(async (key, min) => {
      const cutoff = String(min).startsWith('(') ? Number(String(min).slice(1)) : Number(min) - 1;
      return readKey(key).filter((e) => e.score > cutoff).length;
    });
    const zrangeFn = vi.fn<NonNullable<RedisEvalClient['zrangebyscore']>>(async (key, min) => {
      const cutoff = String(min).startsWith('(') ? Number(String(min).slice(1)) : Number(min) - 1;
      const first = readKey(key).filter((e) => e.score > cutoff)[0];
      return first ? [first.member, String(first.score)] : [];
    });

    const redisAdapter = createRedisBudgetAdapter({ eval: evalFn, zcount: zcountFn, zrangebyscore: zrangeFn }, 'krikbuzz:r5');
    setSharedBudgetAdapter(redisAdapter);
    const limitOneConfig: AiConfig = { ...realConfig, aiDailyBudget: 1, aiMinuteBudget: 1 };

    // Fresh unqueried Redis adapter honestly reports unknown capacity with zero LLM/Redis calls.
    expect(getAiStatus(limitOneConfig)).toEqual({
      mode: 'real', status: 'limited', label: 'AI budget status unknown', circuitOpen: false,
    });
    expect(evalFn).toHaveBeenCalledTimes(0);
    expect(zcountFn).toHaveBeenCalledTimes(0);

    // Read-only refreshCapacity reports available via ZCOUNT with zero LLM calls and zero writes.
    const fetchMock = vi.fn(async () => okJsonResponse({ answer: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshAiBudgetStatus(limitOneConfig, baseMs)).toEqual({
      mode: 'real', status: 'available', label: 'Live AI', circuitOpen: false,
    });
    expect(zcountFn).toHaveBeenCalledTimes(2);
    expect(evalFn).toHaveBeenCalledTimes(0);
    expect(fetchMock).toHaveBeenCalledTimes(0);

    // First consume allowed, second denied daily_budget -> status immediately reports limited with zero extra calls.
    expect(await redisAdapter.consume('ask', 'interactive', { dailyBudget: 1, minuteBudget: 1 }, baseMs))
      .toEqual({ allowed: true });
    expect(await redisAdapter.consume('ask', 'interactive', { dailyBudget: 1, minuteBudget: 1 }, baseMs))
      .toEqual({ allowed: false, reason: 'daily_budget' });

    const evalsBeforeStatus = evalFn.mock.calls.length;
    const zcountsBeforeStatus = zcountFn.mock.calls.length;
    expect(getAiStatus(limitOneConfig)).toEqual({
      mode: 'real', status: 'limited', label: 'AI budget limit reached', circuitOpen: false,
    });
    expect(evalFn.mock.calls.length).toBe(evalsBeforeStatus);
    expect(zcountFn.mock.calls.length).toBe(zcountsBeforeStatus);
    expect(fetchMock).toHaveBeenCalledTimes(0);

    // Still limited before daily window expires, automatically recovers once window expires.
    vi.setSystemTime(baseMs + 86_399_999);
    expect(getAiStatus(limitOneConfig)).toEqual({
      mode: 'real', status: 'limited', label: 'AI budget limit reached', circuitOpen: false,
    });
    vi.setSystemTime(baseMs + 86_400_000);
    expect(getAiStatus(limitOneConfig)).toEqual({
      mode: 'real', status: 'available', label: 'Live AI', circuitOpen: false,
    });

    // Background reserved_headroom denial must NOT mark interactive status limited.
    vi.setSystemTime(baseMs);
    const headroomAdapter = createRedisBudgetAdapter({ eval: evalFn }, 'krikbuzz:r5:headroom');
    setSharedBudgetAdapter(headroomAdapter);
    const headroomCfg: AiConfig = { ...realConfig, aiDailyBudget: 10, aiMinuteBudget: 4 };
    await headroomAdapter.consume('ask', 'interactive', { dailyBudget: 10, minuteBudget: 4 }, baseMs);
    await headroomAdapter.consume('ask', 'interactive', { dailyBudget: 10, minuteBudget: 4 }, baseMs);
    await headroomAdapter.consume('ask', 'interactive', { dailyBudget: 10, minuteBudget: 4 }, baseMs);
    expect(await headroomAdapter.consume('commentary', 'background', { dailyBudget: 10, minuteBudget: 4 }, baseMs))
      .toEqual({ allowed: false, reason: 'reserved_headroom' });
    expect(getAiStatus(headroomCfg)).toEqual({
      mode: 'real', status: 'available', label: 'Live AI', circuitOpen: false,
    });

    // Scalar-only mock Redis denial flips status to limited and read-only eval refresh path works.
    const scalarEval = vi.fn<RedisEvalClient['eval']>()
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce([0, 0, baseMs + 60_000, baseMs + 86_400_000]);
    const scalarAdapter = createRedisBudgetAdapter({ eval: scalarEval }, 'krikbuzz:r5:scalar');
    setSharedBudgetAdapter(scalarAdapter);
    expect(await scalarAdapter.consume('ask', 'interactive', { dailyBudget: 10, minuteBudget: 1 }, baseMs))
      .toEqual({ allowed: false, reason: 'minute_budget' });
    expect(getAiStatus({ ...realConfig, aiDailyBudget: 10, aiMinuteBudget: 1 })).toEqual({
      mode: 'real', status: 'limited', label: 'AI budget limit reached', circuitOpen: false,
    });
    vi.setSystemTime(baseMs + 59_999);
    expect(getAiStatus({ ...realConfig, aiDailyBudget: 10, aiMinuteBudget: 1 })).toEqual({
      mode: 'real', status: 'limited', label: 'AI budget limit reached', circuitOpen: false,
    });
    vi.setSystemTime(baseMs + 60_000);
    expect(getAiStatus({ ...realConfig, aiDailyBudget: 10, aiMinuteBudget: 1 })).toEqual({
      mode: 'real', status: 'available', label: 'Live AI', circuitOpen: false,
    });
    expect(await refreshAiBudgetStatus({ ...realConfig, aiDailyBudget: 10, aiMinuteBudget: 1 }, baseMs + 60_000))
      .toEqual({ mode: 'real', status: 'available', label: 'Live AI', circuitOpen: false });
    expect(scalarEval).toHaveBeenCalledTimes(2);
  });

  it('AI-3 enforces zero-budget limits without calling fetch or Redis', async () => {
    const fetchMock = vi.fn(async () => okJsonResponse({ answer: 'should not run' }));
    vi.stubGlobal('fetch', fetchMock);

    const zeroDaily: AiConfig = { ...realConfig, aiDailyBudget: 0, aiMinuteBudget: 10 };
    const zeroMinute: AiConfig = { ...realConfig, aiDailyBudget: 10, aiMinuteBudget: 0 };

    expect(getAiStatus(zeroDaily)).toEqual({
      mode: 'real', status: 'limited', label: 'AI budget limit reached', circuitOpen: false,
    });
    expect(getAiStatus(zeroMinute)).toEqual({
      mode: 'real', status: 'limited', label: 'AI budget limit reached', circuitOpen: false,
    });
    expect(await providerJson(zeroDaily, 'ask', 'Pick', {})).toBeNull();
    expect(await providerJson(zeroMinute, 'moderate', 'Check', {})).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(0);

    const evalFn = vi.fn();
    setSharedBudgetAdapter(createRedisBudgetAdapter({ eval: evalFn }, 'krikbuzz:r5:zero'));
    expect(await providerJson(zeroDaily, 'ask', 'Pick', {})).toBeNull();
    expect(await providerJson(zeroMinute, 'moderate', 'Check', {})).toBeNull();
    expect(evalFn).toHaveBeenCalledTimes(0);
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });
});
