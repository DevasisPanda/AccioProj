import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";
import { config } from "dotenv";

config({ path: ".env" });

export type JsonObject = Record<string, unknown>;

export interface HttpResult {
  status: number;
  body: unknown;
  headers: Headers;
}

export interface Listener {
  origin: string;
  adminEmail: string;
  adminPassword: string;
  close(): Promise<void>;
}

export function jsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected JSON object");
  return value as JsonObject;
}

export async function request(listener: Listener, path: string, method = "GET", body?: unknown,
  token?: string): Promise<HttpResult> {
  const response = await fetch(new URL(path, listener.origin), {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return { status: response.status, headers: response.headers,
    body: response.status === 204 ? null : await response.json() };
}

async function availablePort(): Promise<number> {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address !== "object") throw new Error("Could not allocate test port");
  await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return address.port;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const finished = once(child, "exit").catch(() => undefined);
  child.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([finished, new Promise<void>(resolve => {
    timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 4000);
  })]);
  if (timer) clearTimeout(timer);
}

export async function startListener(
  enableSimulator = false,
  options?: { syntheticPush?: boolean; exposeInstanceId?: boolean; instanceId?: string },
): Promise<Listener> {
  const database = process.env.TEST_DATABASE_URL;
  if (!database) throw new Error("TEST_DATABASE_URL is required for isolated contract tests");
  const parsedDatabase = new URL(database);
  if (!/(?:^|[_-])test(?:$|[_-])/.test(decodeURIComponent(parsedDatabase.pathname.slice(1)))) {
    throw new Error("Contract tests require an isolated database identified as test");
  }
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword) throw new Error("Test admin configuration is required");
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const redis = process.env.REDIS_URL ? new URL(process.env.REDIS_URL) : undefined;
  if (redis) redis.pathname = "/13";
  const child = spawn(process.execPath, ["--import", "tsx", "apps/server/src/main.ts"], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      PUBLIC_ORIGIN: origin,
      INSTANCE_ID: options?.instanceId ?? `contract-${port}`,
      EXPOSE_INSTANCE_ID: options?.exposeInstanceId ? "true" : "false",
      DATABASE_URL: database,
      TEST_DATABASE_URL: database,
      ...(redis ? { REDIS_URL: redis.toString() } : {}),
      ENABLE_SIMULATOR: enableSimulator ? "true" : "false",
      BALL_INTERVAL_MS: "2000",
      LLM_MODE: "degraded",
      ...(options?.syntheticPush ? {
        VAPID_PUBLIC_KEY: "synthetic-public-key",
        VAPID_PRIVATE_KEY: "synthetic-private-key",
        VAPID_SUBJECT: "mailto:test@example.invalid",
        PUSH_ALLOWED_HOSTS: "push.example.invalid",
      } : {}),
    },
    // The server's startup output may contain private connection information.
    stdio: "ignore",
  });
  const listener = { origin, adminEmail, adminPassword, close: () => stop(child) };
  const startedAt = performance.now();
  let lastHealthStatus: number | string = "none";
  let spawnErrorName = "none";
  child.on("error", (err) => {
    spawnErrorName = err?.name || "Error";
  });
  try {
    const deadline = startedAt + 25_000;
    while (performance.now() < deadline && spawnErrorName === "none" && child.exitCode === null) {
      try {
        const health = await request(listener, "/api/health");
        lastHealthStatus = health.status;
        if (health.status === 200) return listener;
      } catch (pollErr) {
        lastHealthStatus = pollErr instanceof Error ? pollErr.name : "fetch_error";
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const finalStage = child.exitCode !== null || child.signalCode !== null || spawnErrorName !== "none"
      ? "exit"
      : "timeout";
    const elapsedMs = Math.round(performance.now() - startedAt);
    throw new Error(
      `Isolated API did not become ready (stage=${finalStage}, elapsedMs=${elapsedMs}, exitCode=${child.exitCode ?? "null"}, signal=${child.signalCode ?? "null"}, lastHealth=${lastHealthStatus}, spawnError=${spawnErrorName})`,
    );
  } catch (error) {
    await stop(child);
    throw error;
  }
}

export async function loginAdmin(listener: Listener): Promise<string> {
  const result = await request(listener, "/api/auth/login", "POST", {
    email: listener.adminEmail, password: listener.adminPassword,
  });
  const body = jsonObject(result.body);
  if (result.status !== 200 || typeof body.token !== "string") throw new Error("Test admin login failed");
  if (jsonObject(body.user).role !== "admin") throw new Error("Test admin role is missing");
  return body.token;
}

export async function demo(listener: Listener): Promise<JsonObject> {
  const result = await request(listener, "/api/matches");
  if (result.status !== 200 || !Array.isArray(result.body)) throw new Error("Could not retrieve match list");
  const match = result.body.map(jsonObject).find(item => item.id === "demo");
  if (!match) throw new Error("Demo match is missing");
  return match;
}
