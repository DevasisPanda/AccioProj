type Environment = Readonly<Record<string, string | undefined>>;
type Mode = "development" | "test" | "production";
type LlmMode = "real" | "degraded" | "test";
type LlmProvider = "gemini" | "groq" | "openrouter" | "openai";

export interface AppConfig {
  nodeEnv: Mode;
  port: number;
  instanceId: string;
  publicOrigin: string;
  databaseUrl: string;
  testDatabaseUrl?: string;
  redisEnabled: boolean;
  redisUrl?: string;
  jwtSecret: string;
  adminEmail?: string;
  adminPassword?: string;
  enableSimulator: boolean;
  ballIntervalMs: number;
  llmMode: LlmMode;
  llmProvider?: LlmProvider;
  llmApiKey?: string;
  llmModel?: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  pushAllowedHosts: string[];
  scaleMode: boolean;
  trustProxy: boolean | number | string;
  exposeInstanceId: boolean;
  aiDailyBudget: number;
  aiMinuteBudget: number;
}

export interface ConfigOptions {
  scale?: boolean;
  requireAdmin?: boolean;
}

function invalid(name: string, reason: string): never {
  // Do not include a configured value in errors. URLs can contain credentials.
  throw new Error(`Invalid configuration: ${name} ${reason}`);
}

function value(env: Environment, name: string): string | undefined {
  const result = env[name];
  return result?.trim() ? result : undefined;
}

function required(env: Environment, name: string): string {
  return value(env, name) ?? invalid(name, "is required.");
}

function enumValue<const Choices extends readonly string[]>(
  input: string,
  choices: Choices,
  name: string,
): Choices[number] {
  if (!choices.includes(input)) {
    invalid(name, `must be one of ${choices.join(", ")}.`);
  }
  return input as Choices[number];
}

function booleanValue(env: Environment, name: string, defaultValue: boolean): boolean {
  const input = value(env, name);
  if (input === undefined) return defaultValue;
  if (input === "true") return true;
  if (input === "false") return false;
  return invalid(name, "must be true or false.");
}

function integerValue(
  env: Environment,
  name: string,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  const input = value(env, name) ?? String(defaultValue);
  if (!/^\d+$/.test(input)) return invalid(name, "must be an integer.");
  const parsed = Number(input);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return invalid(name, `must be between ${minimum} and ${maximum}.`);
  }
  return parsed;
}

function parsedUrl(input: string, protocols: readonly string[], name: string): URL {
  let result: URL;
  try {
    result = new URL(input);
  } catch {
    return invalid(name, "must be a valid absolute URL.");
  }
  if (!protocols.includes(result.protocol) || !result.hostname) {
    invalid(name, `must use ${protocols.join(" or ")}.`);
  }
  return result;
}

function isPlaceholder(input: string): boolean {
  return /^(replace[-_ ]with|change[-_ ]me|your[-_ ]|example|placeholder)/i.test(input)
    || input === "secret" || input === "password";
}

function identity(url: URL): string {
  // Ignore authentication and connection options when determining database identity.
  return `${url.hostname.toLowerCase()}:${url.port || "5432"}/${decodeURIComponent(url.pathname.slice(1))}`;
}

export function loadConfig(
  env: Environment = process.env,
  options: ConfigOptions = {},
): AppConfig {
  const nodeEnv = enumValue(value(env, "NODE_ENV") ?? "development",
    ["development", "test", "production"], "NODE_ENV");
  const port = integerValue(env, "PORT", 3000, 1, 65535);
  const publicOriginInput = value(env, "PUBLIC_ORIGIN");
  if (nodeEnv === "production" && !publicOriginInput) invalid("PUBLIC_ORIGIN", "is required.");
  const origin = parsedUrl(publicOriginInput ?? "http://localhost:8080", ["http:", "https:"], "PUBLIC_ORIGIN");
  if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    invalid("PUBLIC_ORIGIN", "must contain only the origin.");
  }
  if (nodeEnv === "production" && origin.protocol !== "https:") {
    invalid("PUBLIC_ORIGIN", "must use HTTPS in production.");
  }

  const databaseUrl = required(env, "DATABASE_URL");
  const database = parsedUrl(databaseUrl, ["postgresql:", "postgres:"], "DATABASE_URL");
  if (!database.pathname.slice(1)) invalid("DATABASE_URL", "must name a database.");
  if (isPlaceholder(database.password)) invalid("DATABASE_URL", "uses a placeholder password.");
  const testDatabaseUrl = value(env, "TEST_DATABASE_URL");
  if (testDatabaseUrl) {
    const testDatabase = parsedUrl(testDatabaseUrl, ["postgresql:", "postgres:"], "TEST_DATABASE_URL");
    const testName = decodeURIComponent(testDatabase.pathname.slice(1));
    if (!/(?:^|[_-])test(?:$|[_-])/.test(testName) || isPlaceholder(testDatabase.password)) {
      invalid("TEST_DATABASE_URL", "must identify an isolated test database with configured credentials.");
    }
    if (identity(database) === identity(testDatabase) && nodeEnv !== "test") {
      invalid("TEST_DATABASE_URL", "must differ from the running database.");
    }
  }

  const redisEnabled = booleanValue(env, "REDIS_ENABLED", true);
  const scaleMode = booleanValue(env, "SCALE_MODE", false);
  const redisUrl = value(env, "REDIS_URL");
  if (redisEnabled) {
    parsedUrl(required(env, "REDIS_URL"), ["redis:", "rediss:"], "REDIS_URL");
  } else if (options.scale || scaleMode || nodeEnv === "production") {
    invalid("REDIS_ENABLED", "must be true for scale and production.");
  }

  const jwtSecret = required(env, "JWT_SECRET");
  if (jwtSecret.length < 32 || new Set(jwtSecret).size < 10 || isPlaceholder(jwtSecret)) {
    invalid("JWT_SECRET", "must contain at least 32 high-entropy characters.");
  }

  const adminEmail = value(env, "ADMIN_EMAIL");
  const adminPassword = value(env, "ADMIN_PASSWORD");
  if (options.requireAdmin || adminEmail || adminPassword) {
    if (!adminEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
      invalid("ADMIN_EMAIL", "must be a valid email.");
    }
    if (!adminPassword || adminPassword.length < 12 || isPlaceholder(adminPassword)) {
      invalid("ADMIN_PASSWORD", "must contain at least 12 non-placeholder characters.");
    }
  }

  const enableSimulator = booleanValue(env, "ENABLE_SIMULATOR", true);
  const ballIntervalMs = integerValue(env, "BALL_INTERVAL_MS", 2000, 1, 2999);
  const llmMode = enumValue(value(env, "LLM_MODE") ?? "degraded",
    ["real", "degraded", "test"], "LLM_MODE");
  const providerInput = value(env, "LLM_PROVIDER");
  const llmProvider = providerInput === undefined ? undefined : enumValue(providerInput,
    ["gemini", "groq", "openrouter", "openai"], "LLM_PROVIDER");
  const llmApiKey = value(env, "LLM_API_KEY");
  const llmModel = value(env, "LLM_MODEL");
  if (llmMode === "test" && nodeEnv !== "test") invalid("LLM_MODE", "test mode requires NODE_ENV=test.");
  if (nodeEnv === "production" && llmMode !== "real") invalid("LLM_MODE", "must be real in production.");
  if (llmMode === "real") {
    if (!llmProvider) invalid("LLM_PROVIDER", "is required in real mode.");
    if (!llmApiKey || isPlaceholder(llmApiKey)) invalid("LLM_API_KEY", "is required in real mode.");
    if (!llmModel) invalid("LLM_MODEL", "is required in real mode.");
  }

  const vapidPublicKey = value(env, "VAPID_PUBLIC_KEY");
  const vapidPrivateKey = value(env, "VAPID_PRIVATE_KEY");
  const vapidSubject = value(env, "VAPID_SUBJECT");
  if (vapidPublicKey || vapidPrivateKey || vapidSubject) {
    if (!vapidPublicKey || !vapidPrivateKey || !vapidSubject) {
      invalid("VAPID", "requires public key, private key and subject together.");
    }
    if (!/^[-_A-Za-z0-9]+$/.test(vapidPublicKey) || !/^[-_A-Za-z0-9]+$/.test(vapidPrivateKey)) {
      invalid("VAPID", "requires URL-safe base64 keys.");
    }
    if (!/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(vapidSubject)) {
      parsedUrl(vapidSubject, ["https:"], "VAPID_SUBJECT");
    }
  }
  const pushAllowedHosts = (value(env, "PUSH_ALLOWED_HOSTS")
    ?? "fcm.googleapis.com,updates.push.services.mozilla.com,web.push.apple.com")
    .split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (pushAllowedHosts.some((host) => !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host))) {
    invalid("PUSH_ALLOWED_HOSTS", "requires a comma-separated list of exact hostnames.");
  }

  const trustProxyRaw = value(env, "TRUST_PROXY");
  let trustProxy: boolean | number | string = false;
  if (trustProxyRaw === "true") trustProxy = true;
  else if (trustProxyRaw === "false" || trustProxyRaw === undefined) trustProxy = false;
  else if (/^\d+$/.test(trustProxyRaw)) {
    const hops = Number(trustProxyRaw);
    if (!Number.isSafeInteger(hops) || hops > 10) invalid("TRUST_PROXY", "must be false, true, a hop count (0-10), or subnet list.");
    trustProxy = hops;
  } else {
    trustProxy = trustProxyRaw.trim();
  }
  const exposeInstanceId = booleanValue(env, "EXPOSE_INSTANCE_ID", false);
  const aiDailyBudget = integerValue(env, "AI_DAILY_BUDGET", 5000, 0, 1_000_000);
  const aiMinuteBudget = integerValue(env, "AI_MINUTE_BUDGET", 60, 0, 10_000);

  return {
    nodeEnv, port, instanceId: value(env, "INSTANCE_ID") ?? "local",
    publicOrigin: origin.origin, databaseUrl, testDatabaseUrl, redisEnabled, redisUrl,
    jwtSecret, adminEmail, adminPassword, enableSimulator, ballIntervalMs,
    llmMode, llmProvider, llmApiKey, llmModel,
    vapidPublicKey, vapidPrivateKey, vapidSubject, pushAllowedHosts,
    scaleMode, trustProxy, exposeInstanceId, aiDailyBudget, aiMinuteBudget,
  };
}
