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

export interface BudgetCapacityState {
  available: boolean | null;
  reason?: 'daily_budget' | 'minute_budget' | 'reserved_headroom';
  retryAtMs?: number;
}

export interface SharedBudgetAdapter {
  consume(
    operation: AiOperation,
    priority: AiPriority,
    limits: AiBudgetLimits,
    nowMs: number,
  ): BudgetReservation | Promise<BudgetReservation>;
  hasCapacity?(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): boolean;
  getCapacityState?(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): BudgetCapacityState;
  refreshCapacity?(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): Promise<BudgetReservation>;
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

  getCapacityState(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): BudgetCapacityState {
    const check = this.evaluate(priority, limits, nowMs);
    return check.allowed
      ? { available: true }
      : { available: false, ...(check.reason ? { reason: check.reason } : {}) };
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

export function getBudgetCapacityState(
  priority: AiPriority,
  limits: AiBudgetLimits,
  nowMs: number,
): BudgetCapacityState {
  if (limits.dailyBudget <= 0) return { available: false, reason: 'daily_budget' };
  if (limits.minuteBudget <= 0) return { available: false, reason: 'minute_budget' };
  if (typeof activeAdapter.getCapacityState === 'function') {
    return activeAdapter.getCapacityState(priority, limits, nowMs);
  }
  if (typeof activeAdapter.hasCapacity === 'function') {
    return { available: activeAdapter.hasCapacity(priority, limits, nowMs) };
  }
  return { available: null };
}

export function hasBudgetCapacity(
  priority: AiPriority,
  limits: AiBudgetLimits,
  nowMs: number,
): boolean {
  return getBudgetCapacityState(priority, limits, nowMs).available === true;
}

export async function refreshBudgetCapacity(
  priority: AiPriority,
  limits: AiBudgetLimits,
  nowMs = Date.now(),
): Promise<BudgetReservation> {
  if (limits.dailyBudget <= 0) return { allowed: false, reason: 'daily_budget' };
  if (limits.minuteBudget <= 0) return { allowed: false, reason: 'minute_budget' };
  if (typeof activeAdapter.refreshCapacity === 'function') {
    return activeAdapter.refreshCapacity(priority, limits, nowMs);
  }
  const state = getBudgetCapacityState(priority, limits, nowMs);
  return state.available === false ? { allowed: false, reason: state.reason } : { allowed: true };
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

export function releaseCircuitProbeSlot(): void {
  if (circuitState === 'half_open') {
    halfOpenInFlight = false;
  }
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
  zcount?(key: string, min: string | number, max: string | number): Promise<number | string>;
  zrangebyscore?(
    key: string,
    min: string | number,
    max: string | number,
    withScores: 'WITHSCORES',
    limit: 'LIMIT',
    offset: number,
    count: number,
  ): Promise<string[]>;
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
local oldest_min = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local oldest_day = redis.call('ZRANGE', KEYS[2], 0, 0, 'WITHSCORES')
local min_reset = oldest_min[2] and (tonumber(oldest_min[2]) + 60000) or (now + 60000)
local day_reset = oldest_day[2] and (tonumber(oldest_day[2]) + 86400000) or (now + 86400000)
if daily_count >= daily_limit then return { 1, min_reset, day_reset, minute_count, daily_count } end
if minute_count >= minute_limit then return { 2, min_reset, day_reset, minute_count, daily_count } end
if daily_count >= daily_cap or minute_count >= minute_cap then return { 3, min_reset, day_reset, minute_count, daily_count } end
redis.call('ZADD', KEYS[1], now, member)
redis.call('PEXPIRE', KEYS[1], 61000)
redis.call('ZADD', KEYS[2], now, member)
redis.call('PEXPIRE', KEYS[2], 86401000)
local new_min_count = minute_count + 1
local new_day_count = daily_count + 1
if not oldest_min[2] then min_reset = now + 60000 end
if not oldest_day[2] then day_reset = now + 86400000 end
return { 0, min_reset, day_reset, new_min_count, new_day_count }
`;

const REDIS_CHECK_CAPACITY_SCRIPT = `
local now = tonumber(ARGV[1])
local min_cutoff = string.format('%.0f', now - 60000)
local day_cutoff = string.format('%.0f', now - 86400000)
local minute_count = redis.call('ZCOUNT', KEYS[1], '(' .. min_cutoff, '+inf')
local daily_count = redis.call('ZCOUNT', KEYS[2], '(' .. day_cutoff, '+inf')
local oldest_min = redis.call('ZRANGEBYSCORE', KEYS[1], '(' .. min_cutoff, '+inf', 'WITHSCORES', 'LIMIT', 0, 1)
local oldest_day = redis.call('ZRANGEBYSCORE', KEYS[2], '(' .. day_cutoff, '+inf', 'WITHSCORES', 'LIMIT', 0, 1)
local min_reset = oldest_min[2] and (tonumber(oldest_min[2]) + 60000) or (now + 60000)
local day_reset = oldest_day[2] and (tonumber(oldest_day[2]) + 86400000) or (now + 86400000)
return { minute_count, daily_count, min_reset, day_reset }
`;

/** Creates a Redis-backed shared AI budget adapter with safe in-process fallback on Redis errors. */
export function createRedisBudgetAdapter(
  redis: RedisEvalClient,
  keyPrefix = 'krikbuzz:ai:budget',
): SharedBudgetAdapter {
  let seq = 0;
  let hasObserved = false;
  let usingFallback = false;
  let dailyBlocked: { untilMs: number; limit: number } | null = null;
  let minuteBlocked: { untilMs: number; limit: number } | null = null;
  let backgroundBlocked: { untilMs: number; minuteCap: number; dailyCap: number } | null = null;
  const fallback = new InProcessBudgetAdapter();

  function pruneExpired(nowMs: number): void {
    if (dailyBlocked && nowMs >= dailyBlocked.untilMs) dailyBlocked = null;
    if (minuteBlocked && nowMs >= minuteBlocked.untilMs) minuteBlocked = null;
    if (backgroundBlocked && nowMs >= backgroundBlocked.untilMs) backgroundBlocked = null;
  }

  function applyCounts(
    minuteCount: number,
    dailyCount: number,
    minResetMs: number,
    dayResetMs: number,
    limits: AiBudgetLimits,
    nowMs: number,
  ): void {
    hasObserved = true;
    usingFallback = false;
    const { minuteCap, dailyCap } = backgroundCaps(limits);
    const safeMinReset = Number.isFinite(minResetMs) && minResetMs > nowMs
      ? minResetMs
      : nowMs + MINUTE_WINDOW_MS;
    const safeDayReset = Number.isFinite(dayResetMs) && dayResetMs > nowMs
      ? dayResetMs
      : nowMs + DAY_WINDOW_MS;

    dailyBlocked = dailyCount >= limits.dailyBudget
      ? { untilMs: safeDayReset, limit: limits.dailyBudget }
      : null;
    minuteBlocked = minuteCount >= limits.minuteBudget
      ? { untilMs: safeMinReset, limit: limits.minuteBudget }
      : null;
    if (dailyCount >= dailyCap || minuteCount >= minuteCap) {
      const untilMs = Math.max(
        dailyCount >= dailyCap ? safeDayReset : 0,
        minuteCount >= minuteCap ? safeMinReset : 0,
      );
      backgroundBlocked = { untilMs, minuteCap, dailyCap };
    } else {
      backgroundBlocked = null;
    }
  }

  function applyScalarCode(code: number, priority: AiPriority, limits: AiBudgetLimits, nowMs: number): void {
    hasObserved = true;
    usingFallback = false;
    const { minuteCap, dailyCap } = backgroundCaps(limits);
    if (code === 0) {
      dailyBlocked = null;
      minuteBlocked = null;
      if (priority === 'background') backgroundBlocked = null;
      return;
    }
    if (code === 1) {
      dailyBlocked = { untilMs: nowMs + DAY_WINDOW_MS, limit: limits.dailyBudget };
      return;
    }
    if (code === 2) {
      minuteBlocked = { untilMs: nowMs + MINUTE_WINDOW_MS, limit: limits.minuteBudget };
      return;
    }
    if (code === 3) {
      backgroundBlocked = { untilMs: nowMs + MINUTE_WINDOW_MS, minuteCap, dailyCap };
    }
  }

  function getRedisCapacityState(priority: AiPriority, limits: AiBudgetLimits, nowMs: number): BudgetCapacityState {
    if (limits.dailyBudget <= 0) return { available: false, reason: 'daily_budget' };
    if (limits.minuteBudget <= 0) return { available: false, reason: 'minute_budget' };
    if (usingFallback) return fallback.getCapacityState!(priority, limits, nowMs);
    pruneExpired(nowMs);
    if (dailyBlocked && limits.dailyBudget <= dailyBlocked.limit) {
      return { available: false, reason: 'daily_budget', retryAtMs: dailyBlocked.untilMs };
    }
    if (minuteBlocked && limits.minuteBudget <= minuteBlocked.limit) {
      return { available: false, reason: 'minute_budget', retryAtMs: minuteBlocked.untilMs };
    }
    if (priority === 'background') {
      const { minuteCap, dailyCap } = backgroundCaps(limits);
      if (minuteCap <= 0 || dailyCap <= 0) {
        return { available: false, reason: 'reserved_headroom' };
      }
      if (backgroundBlocked && (dailyCap <= backgroundBlocked.dailyCap || minuteCap <= backgroundBlocked.minuteCap)) {
        return { available: false, reason: 'reserved_headroom', retryAtMs: backgroundBlocked.untilMs };
      }
    }
    if (!hasObserved) return { available: null };
    return { available: true };
  }

  async function readOldestResetMs(key: string, cutoffMs: number, windowMs: number, nowMs: number): Promise<number> {
    if (typeof redis.zrangebyscore !== 'function') return nowMs + windowMs;
    const oldest = await redis.zrangebyscore(key, `(${cutoffMs}`, '+inf', 'WITHSCORES', 'LIMIT', 0, 1);
    if (Array.isArray(oldest) && oldest.length >= 2) {
      const score = Number(oldest[1]);
      if (Number.isFinite(score)) return score + windowMs;
    }
    return nowMs + windowMs;
  }

  return {
    async consume(operation, priority, limits, nowMs) {
      if (limits.dailyBudget <= 0) return { allowed: false, reason: 'daily_budget' };
      if (limits.minuteBudget <= 0) return { allowed: false, reason: 'minute_budget' };
      const { minuteCap, dailyCap } = priority === 'background'
        ? backgroundCaps(limits)
        : { minuteCap: limits.minuteBudget, dailyCap: limits.dailyBudget };
      const member = `${nowMs}:${operation}:${++seq}:${Math.random().toString(36).slice(2, 10)}`;
      try {
        const raw = await redis.eval(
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
        );
        let code: number;
        if (Array.isArray(raw) && raw.length >= 5) {
          code = Number(raw[0]);
          const minResetMs = Number(raw[1]);
          const dayResetMs = Number(raw[2]);
          const minuteCount = Number(raw[3]);
          const dailyCount = Number(raw[4]);
          if (Number.isFinite(minuteCount) && Number.isFinite(dailyCount)) {
            applyCounts(minuteCount, dailyCount, minResetMs, dayResetMs, limits, nowMs);
          } else {
            applyScalarCode(code, priority, limits, nowMs);
          }
        } else {
          code = Number(raw);
          if (code === 0 || code === 1 || code === 2 || code === 3) {
            applyScalarCode(code, priority, limits, nowMs);
          }
        }
        if (code === 0) return { allowed: true };
        if (code === 1) return { allowed: false, reason: 'daily_budget' };
        if (code === 2) return { allowed: false, reason: 'minute_budget' };
        if (code === 3) return { allowed: false, reason: 'reserved_headroom' };
      } catch {
        // Fall back locally so transient Redis blips do not silently crash AI routes or scoring.
        usingFallback = true;
        return fallback.consume(operation, priority, limits, nowMs);
      }
      usingFallback = true;
      return fallback.consume(operation, priority, limits, nowMs);
    },
    hasCapacity(priority, limits, nowMs) {
      return getRedisCapacityState(priority, limits, nowMs).available === true;
    },
    getCapacityState(priority, limits, nowMs) {
      return getRedisCapacityState(priority, limits, nowMs);
    },
    async refreshCapacity(priority, limits, nowMs) {
      if (limits.dailyBudget <= 0) return { allowed: false, reason: 'daily_budget' };
      if (limits.minuteBudget <= 0) return { allowed: false, reason: 'minute_budget' };
      try {
        let minuteCount: number;
        let dailyCount: number;
        let minResetMs = nowMs + MINUTE_WINDOW_MS;
        let dayResetMs = nowMs + DAY_WINDOW_MS;
        if (typeof redis.zcount === 'function') {
          const minCutoff = nowMs - MINUTE_WINDOW_MS;
          const dayCutoff = nowMs - DAY_WINDOW_MS;
          const [minRaw, dayRaw] = await Promise.all([
            redis.zcount(`${keyPrefix}:min`, `(${minCutoff}`, '+inf'),
            redis.zcount(`${keyPrefix}:day`, `(${dayCutoff}`, '+inf'),
          ]);
          minuteCount = Number(minRaw);
          dailyCount = Number(dayRaw);
          const { minuteCap, dailyCap } = backgroundCaps(limits);
          if (minuteCount > 0 && minuteCount >= minuteCap) {
            minResetMs = await readOldestResetMs(`${keyPrefix}:min`, minCutoff, MINUTE_WINDOW_MS, nowMs);
          }
          if (dailyCount > 0 && dailyCount >= dailyCap) {
            dayResetMs = await readOldestResetMs(`${keyPrefix}:day`, dayCutoff, DAY_WINDOW_MS, nowMs);
          }
        } else {
          const raw = await redis.eval(
            REDIS_CHECK_CAPACITY_SCRIPT,
            2,
            `${keyPrefix}:min`,
            `${keyPrefix}:day`,
            nowMs,
          );
          if (!Array.isArray(raw) || raw.length < 4) {
            throw new Error('Unexpected Redis capacity response');
          }
          minuteCount = Number(raw[0]);
          dailyCount = Number(raw[1]);
          minResetMs = Number(raw[2]);
          dayResetMs = Number(raw[3]);
        }
        if (!Number.isFinite(minuteCount) || !Number.isFinite(dailyCount)) {
          throw new Error('Invalid Redis capacity count');
        }
        applyCounts(minuteCount, dailyCount, minResetMs, dayResetMs, limits, nowMs);
        const state = getRedisCapacityState(priority, limits, nowMs);
        return state.available === false ? { allowed: false, reason: state.reason } : { allowed: true };
      } catch {
        usingFallback = true;
        const state = fallback.getCapacityState!(priority, limits, nowMs);
        return state.available === false ? { allowed: false, reason: state.reason } : { allowed: true };
      }
    },
    reset() {
      hasObserved = false;
      usingFallback = false;
      dailyBlocked = null;
      minuteBlocked = null;
      backgroundBlocked = null;
      fallback.reset();
    },
  };
}
