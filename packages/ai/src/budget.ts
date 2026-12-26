export type AiOperation = 'moderate' | 'ask' | 'commentary' | 'summary';
export type AiPriority = 'interactive' | 'background';
export type CircuitState = 'closed' | 'open' | 'half_open';

export interface AiBudgetLimits {
  dailyBudget: number;
  minuteBudget: number;
}

export interface BudgetReservation {
  allowed: boolean;
  reason?: 'daily_budget' | 'minute_budget' | 'reserved_headroom';
}

export interface SharedBudgetAdapter {
  consume(
    operation: AiOperation,
    priority: AiPriority,
    limits: AiBudgetLimits,
    nowMs: number,
  ): BudgetReservation | Promise<BudgetReservation>;
  hasCapacity?(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): boolean;
  reset?(): void;
}

export interface OperationMetrics {
  requests: number;
  validated: number;
  fallbacks: number;
  timeouts: number;
  throttled: number;
  retries: number;
  errors: number;
  tokensIn: number;
  tokensOut: number;
  lastLatencyMs: number;
}

export interface AiMetricsSnapshot {
  operations: Record<AiOperation, OperationMetrics>;
  circuitState: CircuitState;
  circuitOpen: boolean;
  consecutiveFailures: number;
}

const MINUTE_WINDOW_MS = 60_000;
const DAY_WINDOW_MS = 86_400_000;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000;

function emptyOperationMetrics(): OperationMetrics {
  return {
    requests: 0,
    validated: 0,
    fallbacks: 0,
    timeouts: 0,
    throttled: 0,
    retries: 0,
    errors: 0,
    tokensIn: 0,
    tokensOut: 0,
    lastLatencyMs: 0,
  };
}

function backgroundCaps(limits: AiBudgetLimits): { minuteCap: number; dailyCap: number } {
  // Reserve headroom so background commentary/summary cannot starve interactive moderation.
  const minuteCap = limits.minuteBudget <= 1
    ? 0
    : limits.minuteBudget - Math.max(1, Math.ceil(limits.minuteBudget * 0.25));
  const dailyCap = limits.dailyBudget <= 1
    ? 0
    : limits.dailyBudget - Math.max(1, Math.ceil(limits.dailyBudget * 0.1));
  return { minuteCap, dailyCap };
}

class InProcessBudgetAdapter implements SharedBudgetAdapter {
  private timestamps: number[] = [];

  private prune(nowMs: number): void {
    const cutoff = nowMs - DAY_WINDOW_MS;
    let firstValid = 0;
    while (firstValid < this.timestamps.length && this.timestamps[firstValid]! <= cutoff) {
      firstValid += 1;
    }
    if (firstValid > 0) this.timestamps = this.timestamps.slice(firstValid);
  }

  private countSince(cutoffMs: number): number {
    let count = 0;
    for (let i = this.timestamps.length - 1; i >= 0; i -= 1) {
      if (this.timestamps[i]! > cutoffMs) count += 1;
      else break;
    }
    return count;
  }

  private evaluate(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): BudgetReservation {
    this.prune(nowMs);
    const dailyCount = this.timestamps.length;
    const minuteCount = this.countSince(nowMs - MINUTE_WINDOW_MS);
    if (dailyCount >= limits.dailyBudget) return { allowed: false, reason: 'daily_budget' };
    if (minuteCount >= limits.minuteBudget) return { allowed: false, reason: 'minute_budget' };
    if (priority === 'background') {
      const { minuteCap, dailyCap } = backgroundCaps(limits);
      if (dailyCount >= dailyCap || minuteCount >= minuteCap) {
        return { allowed: false, reason: 'reserved_headroom' };
      }
    }
    return { allowed: true };
  }

  consume(
    _operation: AiOperation,
    priority: AiPriority,
    limits: AiBudgetLimits,
    nowMs: number,
  ): BudgetReservation {
    const check = this.evaluate(priority, limits, nowMs);
    if (!check.allowed) return check;
    this.timestamps.push(nowMs);
    return { allowed: true };
  }

  hasCapacity(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): boolean {
    return this.evaluate(priority, limits, nowMs).allowed;
  }

  reset(): void {
    this.timestamps = [];
  }
}

const defaultAdapter = new InProcessBudgetAdapter();
let activeAdapter: SharedBudgetAdapter = defaultAdapter;

const metrics: Record<AiOperation, OperationMetrics> = {
  moderate: emptyOperationMetrics(),
  ask: emptyOperationMetrics(),
  commentary: emptyOperationMetrics(),
  summary: emptyOperationMetrics(),
};

let circuitState: CircuitState = 'closed';
let consecutiveFailures = 0;
let circuitOpenedAt: number | null = null;
let halfOpenInFlight = false;

/** Allows servers to plug in a Redis-backed or distributed budget limiter. */
export function setSharedBudgetAdapter(adapter: SharedBudgetAdapter | null): void {
  activeAdapter = adapter ?? defaultAdapter;
}

export async function consumeBudget(
  operation: AiOperation,
  priority: AiPriority,
  limits: AiBudgetLimits,
  nowMs: number,
): Promise<BudgetReservation> {
  return activeAdapter.consume(operation, priority, limits, nowMs);
}

export function hasBudgetCapacity(
  priority: AiPriority,
  limits: AiBudgetLimits,
  nowMs: number,
): boolean {
  if (limits.dailyBudget <= 0 || limits.minuteBudget <= 0) return false;
  if (typeof activeAdapter.hasCapacity === 'function') {
    return activeAdapter.hasCapacity(priority, limits, nowMs);
  }
  return true;
}

export function isCircuitOpen(nowMs = Date.now()): boolean {
  return circuitState === 'open' && circuitOpenedAt !== null && (nowMs - circuitOpenedAt) < CIRCUIT_COOLDOWN_MS;
}

export function getCircuitState(nowMs = Date.now()): CircuitState {
  if (circuitState === 'open' && circuitOpenedAt !== null && (nowMs - circuitOpenedAt) >= CIRCUIT_COOLDOWN_MS) {
    return 'half_open';
  }
  return circuitState;
}

export function acquireCircuitSlot(nowMs = Date.now()): { allowed: boolean; isProbe: boolean } {
  if (circuitState === 'closed') return { allowed: true, isProbe: false };
  if (circuitState === 'open') {
    if (circuitOpenedAt !== null && (nowMs - circuitOpenedAt) < CIRCUIT_COOLDOWN_MS) {
      return { allowed: false, isProbe: false };
    }
    circuitState = 'half_open';
    halfOpenInFlight = true;
    return { allowed: true, isProbe: true };
  }
  // Half-open strictly permits a single probe request at a time.
  if (halfOpenInFlight) return { allowed: false, isProbe: false };
  halfOpenInFlight = true;
  return { allowed: true, isProbe: true };
}

export function recordCircuitSuccess(): void {
  circuitState = 'closed';
  consecutiveFailures = 0;
  circuitOpenedAt = null;
  halfOpenInFlight = false;
}

export function recordCircuitFailure(nowMs = Date.now(), isProbe = false): void {
  if (isProbe || circuitState === 'half_open') {
    circuitState = 'open';
    circuitOpenedAt = nowMs;
    halfOpenInFlight = false;
    return;
  }
  consecutiveFailures += 1;
  if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuitState = 'open';
    circuitOpenedAt = nowMs;
  }
}

export function recordRequest(operation: AiOperation): void {
  metrics[operation].requests += 1;
}

export function recordValidated(operation: AiOperation): void {
  metrics[operation].validated += 1;
}

export function recordFallback(operation: AiOperation): void {
  metrics[operation].fallbacks += 1;
}

export function recordTimeout(operation: AiOperation, latencyMs: number): void {
  metrics[operation].timeouts += 1;
  metrics[operation].lastLatencyMs = latencyMs;
}

export function recordThrottled(operation: AiOperation): void {
  metrics[operation].throttled += 1;
}

export function recordRetry(operation: AiOperation): void {
  metrics[operation].retries += 1;
}

export function recordError(operation: AiOperation, latencyMs: number): void {
  metrics[operation].errors += 1;
  metrics[operation].lastLatencyMs = latencyMs;
}

export function recordCompletion(operation: AiOperation, latencyMs: number, tokensIn = 0, tokensOut = 0): void {
  metrics[operation].lastLatencyMs = latencyMs;
  if (tokensIn > 0) metrics[operation].tokensIn += tokensIn;
  if (tokensOut > 0) metrics[operation].tokensOut += tokensOut;
}

/** Returns a sanitized, immutable-copy snapshot of AI telemetry with no keys or user text. */
export function getAiMetrics(nowMs = Date.now()): AiMetricsSnapshot {
  return {
    operations: {
      moderate: { ...metrics.moderate },
      ask: { ...metrics.ask },
      commentary: { ...metrics.commentary },
      summary: { ...metrics.summary },
    },
    circuitState: getCircuitState(nowMs),
    circuitOpen: isCircuitOpen(nowMs),
    consecutiveFailures,
  };
}

/** Resets in-process budget windows, circuit breaker, adapter hook, and counters (for tests). */
export function resetAiState(): void {
  defaultAdapter.reset();
  activeAdapter.reset?.();
  activeAdapter = defaultAdapter;
  for (const op of ['moderate', 'ask', 'commentary', 'summary'] as const) {
    metrics[op] = emptyOperationMetrics();
  }
  circuitState = 'closed';
  consecutiveFailures = 0;
  circuitOpenedAt = null;
  halfOpenInFlight = false;
}

export interface RedisEvalClient {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

const REDIS_BUDGET_SCRIPT = `
local now = tonumber(ARGV[1])
local minute_limit = tonumber(ARGV[2])
local daily_limit = tonumber(ARGV[3])
local minute_cap = tonumber(ARGV[4])
local daily_cap = tonumber(ARGV[5])
local member = ARGV[6]
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 60000)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - 86400000)
local minute_count = redis.call('ZCARD', KEYS[1])
local daily_count = redis.call('ZCARD', KEYS[2])
if daily_count >= daily_limit then return 1 end
if minute_count >= minute_limit then return 2 end
if daily_count >= daily_cap or minute_count >= minute_cap then return 3 end
redis.call('ZADD', KEYS[1], now, member)
redis.call('PEXPIRE', KEYS[1], 61000)
redis.call('ZADD', KEYS[2], now, member)
redis.call('PEXPIRE', KEYS[2], 86401000)
return 0
`;

/** Creates a Redis-backed shared AI budget adapter with safe in-process fallback on Redis errors. */
export function createRedisBudgetAdapter(
  redis: RedisEvalClient,
  keyPrefix = 'krikbuzz:ai:budget',
): SharedBudgetAdapter {
  let seq = 0;
  const fallback = new InProcessBudgetAdapter();
  return {
    async consume(operation, priority, limits, nowMs) {
      const { minuteCap, dailyCap } = priority === 'background'
        ? backgroundCaps(limits)
        : { minuteCap: limits.minuteBudget, dailyCap: limits.dailyBudget };
      const member = `${nowMs}:${operation}:${++seq}:${Math.random().toString(36).slice(2, 10)}`;
      try {
        const code = Number(await redis.eval(
          REDIS_BUDGET_SCRIPT,
          2,
          `${keyPrefix}:min`,
          `${keyPrefix}:day`,
          nowMs,
          limits.minuteBudget,
          limits.dailyBudget,
          minuteCap,
          dailyCap,
          member,
        ));
        if (code === 0) return { allowed: true };
        if (code === 1) return { allowed: false, reason: 'daily_budget' };
        if (code === 2) return { allowed: false, reason: 'minute_budget' };
        if (code === 3) return { allowed: false, reason: 'reserved_headroom' };
      } catch {
        // Fall back locally so transient Redis blips do not silently crash AI routes or scoring.
        return fallback.consume(operation, priority, limits, nowMs);
      }
      return fallback.consume(operation, priority, limits, nowMs);
    },
    reset() {
      fallback.reset();
    },
  };
}
