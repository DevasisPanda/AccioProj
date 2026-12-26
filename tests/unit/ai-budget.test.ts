import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRedisBudgetAdapter,
  getAiMetrics,
  getAiStatus,
  moderate,
  commentBall,
  providerJson,
  resetAiState,
  setSharedBudgetAdapter,
  type AiConfig,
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
  it('enforces per-minute budget and reserves headroom for interactive moderation', async () => {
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

  it('enforces daily budget and supports pluggable shared budget adapter', async () => {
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

  it('opens circuit breaker after 5 consecutive failures and recovers via half-open probe', async () => {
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

  it('retries once on transient 503 error and records retry count', async () => {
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

  it('caps retries at one on repeated 429 errors and allows only a single concurrent half-open probe', async () => {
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

  it('returns clean degraded and test statuses without exposing secrets', () => {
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

  it('creates a Redis-backed shared budget adapter with safe in-process fallback', async () => {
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
});
