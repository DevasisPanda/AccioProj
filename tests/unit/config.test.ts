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
    expect(loadConfig(fallback)).toMatchObject({ redisEnabled: false });
    expect(() => loadConfig(fallback, { scale: true })).toThrow(/REDIS_ENABLED/);
    expect(() => loadConfig({ ...base, REDIS_URL: undefined })).toThrow(/REDIS_URL/);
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
