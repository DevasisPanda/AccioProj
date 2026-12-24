import { createServer } from "node:http";
import { once } from "node:events";
import "dotenv/config";
import { expect, it } from "vitest";
import { createPool, migrate, seed } from "@krikbuzz/db";
import { appendBall } from "../../apps/server/src/matches/append.js";
import { RoomHub } from "../../apps/server/src/realtime/hub.js";
import { SocketObserver } from "../contract/socket.js";
import type { Listener } from "../contract/harness.js";

function testDatabase(): string {
  const database = process.env.TEST_DATABASE_URL;
  if (!database || !/(?:^|[_-])test(?:$|[_-])/.test(new URL(database).pathname.slice(1))) {
    throw new Error("An isolated TEST_DATABASE_URL is required");
  }
  return database;
}

async function prepareDemo(pool: ReturnType<typeof createPool>): Promise<void> {
  await migrate(pool);
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword) throw new Error("Test admin configuration is required");
  await seed(pool, { adminEmail, adminPassword });
}

it("SIM-2 SCALE-1 serializes two schedulers competing for the same due tick", async () => {
  const database = testDatabase();
  const first = createPool(database);
  const second = createPool(database);
  try {
    await prepareDemo(first);
    const { rows } = await first.query<{ last_seq: string }>(
      "UPDATE matches SET next_delivery_at=clock_timestamp() WHERE id='demo' RETURNING last_seq");
    const cursor = Number(rows[0]?.last_seq);
    const results = await Promise.all([
      appendBall(first, "demo", "scheduled", 2000),
      appendBall(second, "demo", "scheduled", 2000),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)?.ball.seq).toBe(cursor + 1);
    const after = await first.query<{ last_seq: string }>("SELECT last_seq FROM matches WHERE id='demo'");
    expect(Number(after.rows[0]?.last_seq)).toBe(cursor + 1);
  } finally {
    await Promise.all([first.end(), second.end()]);
  }
}, 12_000);

it("WS-2 SCALE-1 repairs a lost final delivery solely from durable state without any relay", async () => {
  const database = testDatabase();
  const pool = createPool(database);
  await prepareDemo(pool);
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("Could not allocate test listener");
  const origin = `http://127.0.0.1:${address.port}`;
  const hub = new RoomHub(server, pool, origin);
  const observerListener: Listener = { origin, adminEmail: "", adminPassword: "", close: async () => {} };
  let socket: SocketObserver | undefined;
  try {
    const { rows } = await pool.query<{ last_seq: string }>("SELECT last_seq FROM matches WHERE id='demo'");
    expect(rows).toHaveLength(1);
    const cursor = Number(rows[0]?.last_seq);
    socket = new SocketObserver(observerListener, `matchId=demo&since=${cursor}`);
    await socket.sync();
    // Run the real writer but deliberately never start the relay or Redis publisher.
    // The newly committed final event has no following ball to trigger ordinary gap handling.
    const appended = await appendBall(pool, "demo", "manual", 2000);
    expect(appended?.ball.seq).toBe(cursor + 1);
    const activeSocket = socket;
    await activeSocket.until(() => activeSocket.balls().length >= 1);
    expect(activeSocket.balls().map(frame => frame.seq)).toEqual([cursor + 1]);
    expect(activeSocket.balls()[0]?.serverTimestamp).toBe(appended?.ball.serverTimestamp);
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(activeSocket.balls()).toHaveLength(1);
  } finally {
    await socket?.close();
    hub.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
  }
}, 15_000);
