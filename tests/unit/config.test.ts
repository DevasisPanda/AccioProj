import { describe, expect, it } from "vitest";
import { loadConfig } from "../../infra/config.js";

const base = {
  DATABASE_URL: "postgresql://test-user:test-pass@127.0.0.1/krikbuzz",
  TEST_DATABASE_URL: "postgresql://test-user:test-pass@127.0.0.1/krikbuzz_test",
  REDIS_URL: "redis://127.0.0.1:6379",
  JWT_SECRET: "deterministic-isolated-test-key-123456789",
};

describe("BASE-1 configuration", () => {
  it("uses development defaults with the always-live simulator and shared limiter", () => {
    const config = loadConfig(base);
    expect(config).toMatchObject({
      nodeEnv: "development", redisEnabled: true, llmMode: "degraded",
      ballIntervalMs: 2000, enableSimulator: true, port: 3000,
    });
  });

  it("validates the signing key before runtime, without including its value in an error", () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: undefined })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...base, JWT_SECRET: "replace-with-at-least-32-random-characters" }))
      .toThrow("Invalid configuration: JWT_SECRET must contain at least 32 high-entropy characters.");
    expect(() => loadConfig({ ...base, JWT_SECRET: "sensitive" })).not.toThrow(
      /sensitive/,
    );
  });

  it("permits explicit single-node Redis fallback but refuses it in scale mode", () => {
    const fallback = { ...base, REDIS_ENABLED: "false", REDIS_URL: undefined };
    expect(loadConfig(fallback)).toMatchObject({ redisEnabled: false, scaleMode: false });
    expect(() => loadConfig(fallback, { scale: true })).toThrow(/REDIS_ENABLED/);
    expect(() => loadConfig({ ...fallback, SCALE_MODE: "true" })).toThrow(/REDIS_ENABLED/);
    expect(loadConfig({ ...base, SCALE_MODE: "true" })).toMatchObject({ scaleMode: true, redisEnabled: true });
    expect(() => loadConfig({ ...base, REDIS_URL: undefined })).toThrow(/REDIS_URL/);
  });

  it("validates trust proxy, instance header exposure, and AI budget defaults", () => {
    expect(loadConfig(base)).toMatchObject({
      trustProxy: false,
      exposeInstanceId: false,
      aiDailyBudget: 5000,
      aiMinuteBudget: 60,
    });
    expect(loadConfig({ ...base, TRUST_PROXY: "true" }).trustProxy).toBe(true);
    expect(loadConfig({ ...base, TRUST_PROXY: "false" }).trustProxy).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: "0" }).trustProxy).toBe(0);
    expect(loadConfig({ ...base, TRUST_PROXY: "1" }).trustProxy).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: "10" }).trustProxy).toBe(10);
    expect(loadConfig({ ...base, TRUST_PROXY: "10.0.0.0/8" }).trustProxy).toBe("10.0.0.0/8");
    expect(() => loadConfig({ ...base, TRUST_PROXY: "11" })).toThrow(/TRUST_PROXY/);

    expect(loadConfig({ ...base, EXPOSE_INSTANCE_ID: "true" }).exposeInstanceId).toBe(true);
    expect(() => loadConfig({ ...base, EXPOSE_INSTANCE_ID: "yes" })).toThrow(/EXPOSE_INSTANCE_ID/);

    expect(loadConfig({ ...base, AI_DAILY_BUDGET: "0", AI_MINUTE_BUDGET: "0" })).toMatchObject({
      aiDailyBudget: 0,
      aiMinuteBudget: 0,
    });
    expect(loadConfig({ ...base, AI_DAILY_BUDGET: "1000000", AI_MINUTE_BUDGET: "10000" })).toMatchObject({
      aiDailyBudget: 1_000_000,
      aiMinuteBudget: 10_000,
    });
    expect(() => loadConfig({ ...base, AI_DAILY_BUDGET: "1000001" })).toThrow(/AI_DAILY_BUDGET/);
    expect(() => loadConfig({ ...base, AI_DAILY_BUDGET: "-1" })).toThrow(/AI_DAILY_BUDGET/);
    expect(() => loadConfig({ ...base, AI_DAILY_BUDGET: "many" })).toThrow(/AI_DAILY_BUDGET/);
    expect(() => loadConfig({ ...base, AI_MINUTE_BUDGET: "10001" })).toThrow(/AI_MINUTE_BUDGET/);
    expect(() => loadConfig({ ...base, AI_MINUTE_BUDGET: "1.5" })).toThrow(/AI_MINUTE_BUDGET/);
  });

  it("keeps test and running databases isolated", () => {
    expect(() => loadConfig({ ...base, TEST_DATABASE_URL: base.DATABASE_URL }))
      .toThrow(/TEST_DATABASE_URL/);
    expect(() => loadConfig({
      ...base, DATABASE_URL: base.TEST_DATABASE_URL,
      TEST_DATABASE_URL: base.TEST_DATABASE_URL + "?connect_timeout=3",
    })).toThrow(/TEST_DATABASE_URL/);
  });

  it("requires complete real provider and optional admin configuration", () => {
    expect(() => loadConfig({ ...base, LLM_MODE: "real" })).toThrow(/LLM_PROVIDER/);
    expect(loadConfig({
      ...base, LLM_MODE: "real", LLM_PROVIDER: "groq",
      LLM_API_KEY: "synthetic-provider-credential", LLM_MODEL: "test-model",
    }).llmProvider).toBe("groq");
    expect(() => loadConfig(base, { requireAdmin: true })).toThrow(/ADMIN_EMAIL/);
    expect(() => loadConfig({ ...base, BALL_INTERVAL_MS: "3000" })).toThrow(/BALL_INTERVAL_MS/);
    expect(() => loadConfig({ ...base, LLM_MODE: "test" })).toThrow(/LLM_MODE/);
  });
});
