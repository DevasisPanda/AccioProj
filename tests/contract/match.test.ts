import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { demo, jsonObject, loginAdmin, request, startListener, type Listener } from "./harness.js";

describe("HTTP-3 HTTP-2 · match and simulator contracts", () => {
  let listener: Listener;
  let admin: string;
  let startingHead: number;

  beforeAll(async () => {
    listener = await startListener();
    admin = await loginAdmin(listener);
    startingHead = Number((await demo(listener)).latestSeq);
  }, 30_000);
  afterAll(async () => { await listener?.close(); }, 6000);

  it("H04 contains one durable demo, valid scoreboard and cursor", async () => {
    const match = await demo(listener);
    expect(match.status).toBe("live");
    expect(Number.isSafeInteger(match.latestSeq)).toBe(true);
    const score = jsonObject(match.scoreboard);
    expect(score.throughSeq).toBe(match.latestSeq);
    expect(score.overs).toMatch(/^\d+\.[0-5]$/);
    expect(score.runs).toBeGreaterThanOrEqual(0);
  });

  it("SIM-2 H10 advances exactly one committed sequence per administrator call", async () => {
    for (let i = 1; i <= 3; i++) {
      const response = await request(listener, "/api/matches/demo/simulate", "POST", undefined, admin);
      expect(response.status).toBe(200);
      const body = jsonObject(response.body);
      expect(jsonObject(body.ball).seq).toBe(startingHead + i);
      expect(jsonObject(body.scoreboard).throughSeq).toBe(startingHead + i);
    }
    expect((await demo(listener)).latestSeq).toBe(startingHead + 3);
  });

  it("H05 public history is complete and strictly greater than the supplied cursor", async () => {
    const response = await request(listener, `/api/matches/demo/balls?since=${startingHead}`);
    expect(response.status).toBe(200);
    const rows = jsonObject(response.body).balls;
    expect(Array.isArray(rows)).toBe(true);
    const balls = (rows as unknown[]).map(jsonObject);
    expect(balls.map(ball => ball.seq)).toEqual([startingHead + 1, startingHead + 2, startingHead + 3]);
    for (const ball of balls) {
      expect(ball.matchId).toBe("demo");
      expect(ball.totalRuns).toBe(Number(ball.runsOffBat) + Number(ball.extrasRuns));
      expect(ball.serverTimestamp).toEqual(expect.any(Number));
    }
    const zero = await request(listener, "/api/matches/demo/balls?since=0");
    const omitted = await request(listener, "/api/matches/demo/balls");
    expect(omitted.status).toBe(200);
    // Commentary can arrive independently, so compare immutable delivery identities.
    const ids = (result: unknown) => (jsonObject(result).balls as unknown[]).map(row => jsonObject(row).seq);
    expect(ids(zero.body)).toEqual(ids(omitted.body));
    expect(ids(zero.body).slice(-3)).toEqual(balls.map(ball => ball.seq));
    expect((await request(listener, `/api/matches/demo/balls?since=${startingHead + 3}`)).body).toEqual({ balls: [] });
    expect((await request(listener, `/api/matches/demo/balls?since=${startingHead + 1000}`)).body).toEqual({ balls: [] });
  });

  it("H05 rejects negative, fractional, repeated and out-of-range cursors with stable status", async () => {
    for (const cursor of ["-1", "1.5", "1e2", "9007199254740992", "1&since=2", ""]) {
      expect((await request(listener, `/api/matches/demo/balls?since=${cursor}`)).status).toBe(400);
    }
    expect((await request(listener, "/api/matches/absent/balls?since=0")).status).toBe(404);
  });

  it("HTTP-2 DB-1 serves complete cycle-scoped innings scorecard matching committed balls", async () => {
    const match = await demo(listener);
    const scRes = await request(listener, `/api/matches/demo/scorecard?cycle=${match.matchCycle}&innings=${match.currentInnings}`);
    expect(scRes.status).toBe(200);
    const sc = jsonObject(scRes.body);
    expect(sc.matchId).toBe("demo");
    expect(sc.matchCycle).toBe(match.matchCycle);
    expect(sc.innings).toBe(match.currentInnings);
    expect(sc.throughSeq).toBe(match.latestSeq);
    expect(sc.available).toBe(true);
    const ballsRes = await request(listener, "/api/matches/demo/balls?since=0");
    const inningsBalls = (jsonObject(ballsRes.body).balls as unknown[])
      .map(jsonObject)
      .filter((b) => b.matchCycle === match.matchCycle && b.innings === match.currentInnings);
    const expectedExtras = inningsBalls.reduce((sum, b) => sum + Number(b.extrasRuns), 0);
    expect(jsonObject(sc.extras).total).toBe(expectedExtras);
    expect((await request(listener, "/api/matches/demo/scorecard?innings=3")).status).toBe(400);
    expect((await request(listener, "/api/matches/absent/scorecard")).status).toBe(404);
  });
});
