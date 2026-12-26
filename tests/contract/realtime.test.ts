import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { demo, jsonObject, loginAdmin, request, startListener, type Listener } from "./harness.js";
import { SocketObserver } from "./socket.js";

describe("HTTP-3 W01 · real socket delivery", () => {
  let first: Listener;
  let second: Listener;
  let admin: string;
  const observers: SocketObserver[] = [];
  const observe = (listener: Listener, query: string) => {
    const observer = new SocketObserver(listener, query);
    observers.push(observer);
    return observer;
  };
  const append = async () => {
    const result = await request(first, "/api/matches/demo/simulate", "POST", {}, admin);
    expect(result.status).toBe(200);
    return jsonObject(jsonObject(result.body).ball);
  };

  beforeAll(async () => {
    first = await startListener();
    second = await startListener();
    admin = await loginAdmin(first);
  }, 60_000);
  afterAll(async () => {
    await Promise.all(observers.map(socket => socket.close()));
    await Promise.all([first?.close(), second?.close()]);
  }, 8000);

  it("WS-1 rejects unknown matches and invalid cursors with policy close", async () => {
    for (const query of ["matchId=absent", "matchId=demo&since=-1", "matchId=demo&since=1&since=2"]) {
      const observer = observe(first, query);
      const code = await new Promise<number>(resolve => observer.socket.once("close", resolve));
      expect(code).toBe(1008);
    }
  }, 12_000);

  it("WS-1 WS-2 SCALE-1 fans out to two identified upstreams and replays the exact missed suffix", async () => {
    const start = Number((await demo(first)).latestSeq);
    const a = observe(first, `matchId=demo&since=${start}`);
    const b = observe(second, `matchId=demo&since=${start}`);
    await Promise.all([a.sync(), b.sync()]);
    const initial = await append();
    await Promise.all([a.until(() => a.balls().length === 1), b.until(() => b.balls().length === 1)]);
    expect(a.balls()[0]?.seq).toBe(initial.seq);
    expect(b.balls()[0]?.seq).toBe(initial.seq);
    expect(a.balls()[0]?.serverTimestamp).toBe(initial.serverTimestamp);
    await b.close();
    const absent = [await append(), await append(), await append()];
    const returned = observe(first, `matchId=demo&since=${initial.seq}`);
    await returned.sync();
    expect(returned.balls().map(row => row.seq)).toEqual(absent.map(row => row.seq));
    await a.until(() => a.balls().length >= 4);
    expect(a.balls().map(row => row.seq)).toEqual([initial.seq, ...absent.map(row => row.seq)]);
    expect(returned.balls().map(row => jsonObject(row.scoreboard).throughSeq)).toEqual(absent.map(row => row.seq));
    const final = await append();
    await Promise.all([returned.until(() => returned.balls().length >= 4), a.until(() => a.balls().length >= 5)]);
    expect(returned.balls().map(row => row.seq)).toEqual([...absent.map(row => row.seq), final.seq]);
    expect(a.balls().map(row => row.seq)).toEqual([initial.seq, ...absent.map(row => row.seq), final.seq]);
    const omitted = observe(second, "matchId=demo");
    await omitted.sync();
    const history = await request(second, "/api/matches/demo/balls");
    expect(history.status).toBe(200);
    const rows = (jsonObject(history.body).balls as unknown[]).map(jsonObject);
    expect(omitted.balls().map(row => row.seq)).toEqual(rows.map(row => row.seq));
  }, 25_000);

  it("CHAT-1 SCALE-1 enforces one shared Redis quota while fans send through two upstreams", async () => {
    const account = await request(first, "/api/auth/signup", "POST", {
      email: `contract-${randomUUID()}@example.invalid`, name: "Scale Fan", password: "Contract test password 84",
    });
    expect(account.status).toBe(201);
    const token = String(jsonObject(account.body).token);
    const current = Number((await demo(first)).latestSeq);
    const a = observe(first, `matchId=demo&since=${current}`);
    const b = observe(second, `matchId=demo&since=${current}`);
    await Promise.all([a.sync(), b.sync()]);
    const responses = await Promise.all(Array.from({ length: 5 }, (_, index) =>
      request(index % 2 === 0 ? first : second, "/api/matches/demo/chat", "POST",
        { text: "Great ball!" }, token)));
    expect(responses.map(result => result.status)).toEqual([201, 201, 201, 201, 201]);
    const ids = new Set(responses.map(result => jsonObject(jsonObject(result.body).message).id));
    const sixth = await request(second, "/api/matches/demo/chat", "POST", { text: "Great ball!" }, token);
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(0);
    const matching = (socket: SocketObserver) => socket.frames.filter(frame => frame.type === "chat"
      && ids.has(jsonObject(frame.message).id)).map(frame => jsonObject(frame.message).id);
    await Promise.all([a.until(() => matching(a).length >= 5), b.until(() => matching(b).length >= 5)]);
    expect(new Set(matching(a))).toEqual(ids);
    expect(new Set(matching(b))).toEqual(ids);
    expect(matching(a)).toHaveLength(5);
    expect(matching(b)).toHaveLength(5);
  }, 20_000);

  it("SCALE-1 WS-1 omits X-Krikbuzz-Instance by default and sets matching HTTP and WS 101 headers when opted in", async () => {
    const readUpgradeHeader = (target: Listener) =>
      new Promise<string | undefined>((resolve, reject) => {
        const wsUrl = new URL("/ws?matchId=demo", target.origin);
        wsUrl.protocol = "ws:";
        const ws = new WebSocket(wsUrl);
        let seen: string | undefined;
        ws.once("upgrade", (res) => {
          const raw = res.headers["x-krikbuzz-instance"];
          seen = Array.isArray(raw) ? raw[0] : raw;
        });
        ws.once("open", () => ws.close());
        ws.once("close", () => resolve(seen));
        ws.once("error", reject);
      });

    // Default-off listener must omit X-Krikbuzz-Instance on both HTTP and WS 101.
    const defaultHttp = await request(first, "/api/health");
    expect(defaultHttp.headers.get("x-krikbuzz-instance")).toBeNull();
    expect(await readUpgradeHeader(first)).toBeUndefined();

    // Opt-in listener must return the exact validated ID on both HTTP and WS 101.
    const optedIn = await startListener(false, { exposeInstanceId: true, instanceId: "api-probe-1" });
    try {
      const httpRes = await request(optedIn, "/api/health");
      expect(httpRes.headers.get("x-krikbuzz-instance")).toBe("api-probe-1");
      expect(await readUpgradeHeader(optedIn)).toBe("api-probe-1");
    } finally {
      await optedIn.close();
    }
  }, 25_000);
});
