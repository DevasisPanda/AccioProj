import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { demo, jsonObject, loginAdmin, request, startListener, type JsonObject, type Listener } from "./harness.js";
import { SocketObserver } from "./socket.js";

describe("HTTP-3 · predictions, moderation, answers and supporting routes", () => {
  let listener: Listener;
  let admin: string;
  const observations: SocketObserver[] = [];
  const match = "/api/matches/demo";

  async function newFan(): Promise<string> {
    const result = await request(listener, "/api/auth/signup", "POST", {
      email: `contract-${randomUUID()}@example.invalid`,
      password: "Contract test password 84",
      name: "Test Fan",
    });
    expect(result.status).toBe(201);
    const token = jsonObject(result.body).token;
    expect(typeof token).toBe("string");
    return String(token);
  }

  async function append(): Promise<JsonObject> {
    const result = await request(listener, `${match}/simulate`, "POST", {}, admin);
    expect(result.status).toBe(200);
    return jsonObject(result.body);
  }

  beforeAll(async () => {
    listener = await startListener();
    admin = await loginAdmin(listener);
  }, 30_000);

  afterAll(async () => {
    await Promise.all(observations.map(observer => observer.close()));
    await listener?.close();
  }, 8000);

  it("PRED-1 PRED-2 PRED-3 H06 and H07 admit one prediction, close it on first delivery and settle from durable runs", async () => {
    const fan = await newFan();
    const secondFan = await newFan();
    expect((await request(listener, `${match}/predictions`, "POST", { innings: 1, over: 1, bucket: "6-10" })).status).toBe(401);
    expect((await request(listener, `${match}/predictions`, "POST", { innings: 1, over: 1, bucket: "invalid" }, fan)).status).toBe(400);
    // There may be no future over on the final over of an innings. Advance to a real slot.
    let open = (await demo(listener)).nextPrediction;
    for (let i = 0; i < 30 && !open; i++) {
      await append();
      open = (await demo(listener)).nextPrediction;
    }
    let earned = false;
    for (let attempt = 0; attempt < 3 && open && !earned; attempt++) {
      const slot = jsonObject(open);
      const pick = { innings: slot.innings, over: slot.over, bucket: "6-10" };
      const start = Number((await demo(listener)).latestSeq);
      const posted = await request(listener, `${match}/predictions`, "POST", pick, fan);
      expect(posted.status).toBe(201);
      const predictionId = jsonObject(jsonObject(posted.body).prediction).id;
      const duplicate = await request(listener, `${match}/predictions`, "POST", pick, fan);
      expect(duplicate.status).toBe(409);
      expect(duplicate.body).toEqual({ error: "Prediction already submitted for this over" });
      const sameOver = (ball: JsonObject) => ball.matchCycle === slot.matchCycle
        && ball.innings === slot.innings && ball.overNumber === slot.over;
      let started = false;
      for (let delivery = 0; delivery < 45; delivery++) {
        const result = await append();
        const ball = jsonObject(result.ball);
        const scoreboard = jsonObject(result.scoreboard);
        if (sameOver(ball)) {
          if (!started) {
            started = true;
            const locked = await request(listener, `${match}/predictions`, "POST", pick, secondFan);
            expect(locked.status).toBe(409);
            expect(locked.body).toEqual({ error: "Predictions for this over are locked" });
          }
          if (scoreboard.inningsComplete || ball.isLegal && Number(scoreboard.legalBalls) % 6 === 0) {
            const history = await request(listener, `${match}/balls?since=${start}`);
            const rows = (jsonObject(history.body).balls as unknown[]).map(jsonObject).filter(sameOver);
            const actualRuns = rows.reduce((total, row) => total + Number(row.totalRuns), 0);
            const personal = await request(listener, `${match}/predictions/me`, "GET", undefined, fan);
            expect(personal.status).toBe(200);
            const completed = (jsonObject(personal.body).predictions as unknown[]).map(jsonObject)
              .find(row => row.id === predictionId);
            expect(completed).toMatchObject({ status: "scored", pointsAwarded: actualRuns >= 6 && actualRuns <= 10 ? 10 : 3 });
            const board = await request(listener, `${match}/leaderboard`);
            expect(board.status).toBe(200);
            expect(Array.isArray(board.body)).toBe(true);
            earned = true;
            break;
          }
        } else if (started || Number(ball.matchCycle) > Number(slot.matchCycle)
          || ball.matchCycle === slot.matchCycle && Number(ball.innings) > Number(slot.innings)) {
          break;
        }
        if (!started && scoreboard.inningsComplete && ball.innings === slot.innings) break;
      }
      open = (await demo(listener)).nextPrediction;
    }
    expect(earned).toBe(true);
    const otherHistory = await request(listener, `${match}/predictions/me`, "GET", undefined, secondFan);
    expect(otherHistory.body).toEqual({ predictions: [] });
  }, 60_000);

  it("CHAT-1 CHAT-2 CHAT-3 H08 stores approved cricket banter, blocks abuse and enforces the sixth-message quota", async () => {
    const fan = await newFan();
    const abuseFan = await newFan();
    const start = Number((await demo(listener)).latestSeq);
    const observer = new SocketObserver(listener, `matchId=demo&since=${start}`);
    observations.push(observer);
    await observer.sync();
    expect((await request(listener, `${match}/chat`, "POST", { text: " " }, fan)).status).toBe(400);
    expect((await request(listener, `${match}/chat`, "POST", { text: "x".repeat(301) }, fan)).status).toBe(400);
    expect((await request(listener, `${match}/chat`, "POST", { text: "What a terrible shot!" })).status).toBe(401);
    const accepted = await Promise.all(Array.from({ length: 5 }, () =>
      request(listener, `${match}/chat`, "POST", { text: "What a terrible shot!" }, fan)));
    expect(accepted.map(response => response.status)).toEqual([201, 201, 201, 201, 201]);
    const messages = accepted.map(response => jsonObject(jsonObject(response.body).message));
    const limited = await request(listener, `${match}/chat`, "POST", { text: "Bowler got smashed!" }, fan);
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "Rate limit exceeded. Max 5 messages per 10 seconds." });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    const rejected = await request(listener, `${match}/chat`, "POST", { text: "I will kill you" }, abuseFan);
    expect(rejected.status).toBe(422);
    expect(jsonObject(rejected.body)).toMatchObject({ error: "Message blocked by moderation", reason: expect.any(String) });
    const repeated = new Set(messages.map(message => message.id));
    await observer.until(() => observer.frames.filter(frame => frame.type === "chat"
      && repeated.has(jsonObject(frame.message).id)).length >= 5);
    const history = await request(listener, `${match}/chat?limit=50`);
    expect(history.status).toBe(200);
    const stored = (jsonObject(history.body).messages as unknown[]).map(jsonObject);
    expect(stored.filter(row => repeated.has(row.id))).toHaveLength(5);
    const bad = (row: JsonObject) => typeof row.text === "string" && row.text.startsWith("I will");
    expect(stored.some(bad)).toBe(false);
    expect(observer.frames.filter(frame => frame.type === "chat").some(frame => bad(jsonObject(frame.message)))).toBe(false);
  }, 25_000);

  it("AI-2 AI-3 H09 uses real recorded facts and explicitly refuses unsupported weather", async () => {
    const current = await demo(listener);
    const history = await request(listener, `${match}/balls?since=0`);
    expect(history.status).toBe(200);
    const rows = (jsonObject(history.body).balls as unknown[]).map(jsonObject)
      .filter(ball => ball.matchCycle === current.matchCycle);
    const battingStats = new Map<string, { name: string; runs: number }>();
    for (const ball of rows) {
      if (ball.extrasType === "wide" && ball.runsOffBat === 0) continue;
      const key = `${ball.innings}:${ball.strikerName}`;
      const batter = battingStats.get(key) ?? { name: String(ball.strikerName), runs: 0 };
      batter.runs += Number(ball.runsOffBat);
      battingStats.set(key, batter);
    }
    const question = await request(listener, `${match}/ask`, "POST", { question: "Who is the top scorer?" });
    expect(question.status).toBe(200);
    expect(Object.keys(jsonObject(question.body))).toEqual(["answer"]);
    expect(typeof jsonObject(question.body).answer).toBe("string");
    const answer = String(jsonObject(question.body).answer);
    if (battingStats.size) {
      const maximum = Math.max(...[...battingStats.values()].map(batter => batter.runs));
      for (const batter of battingStats.values()) {
        if (batter.runs === maximum) expect(answer).toContain(batter.name);
      }
      expect(answer).toContain(`${maximum} runs`);
    } else {
      expect(answer).toMatch(/no batter/i);
    }
    const refusal = await request(listener, `${match}/ask`, "POST", { question: "What is the weather at the stadium?" });
    expect(refusal.status).toBe(200);
    expect(Object.keys(jsonObject(refusal.body))).toEqual(["answer"]);
    expect(String(jsonObject(refusal.body).answer)).toMatch(/cannot|can.t|not available|not recorded|data|information/i);
    expect((await request(listener, `${match}/ask`, "POST", { question: "" })).status).toBe(400);

    // R3 scope/role/ordinal checks and R7 Hindi/Devanagari parity over real HTTP.
    const eleventh = await request(listener, `${match}/ask`, "POST", { question: "Who is the top scorer in the eleventh innings?" });
    expect(eleventh.status).toBe(200);
    expect(String(jsonObject(eleventh.body).answer)).toBe("I can’t answer that from the recorded match data.");

    const conceded = await request(listener, `${match}/ask`, "POST", { question: "Who has conceded the most runs?" });
    expect(conceded.status).toBe(200);
    const concededAnswer = String(jsonObject(conceded.body).answer);
    const bowlerRuns = new Map<string, number>();
    for (const ball of rows) {
      if (ball.extrasType === "bye" || ball.extrasType === "leg_bye") continue;
      const key = `${ball.innings}:${ball.bowlerName}`;
      bowlerRuns.set(key, (bowlerRuns.get(key) ?? 0) + Number(ball.totalRuns));
    }
    if (bowlerRuns.size) {
      const maxConceded = Math.max(...bowlerRuns.values());
      for (const [key, value] of bowlerRuns) {
        if (value === maxConceded) expect(concededAnswer).toContain(key.split(":").slice(1).join(":"));
      }
      expect(concededAnswer).toMatch(new RegExp(`conceded the .*runs \\(${maxConceded}\\)|\\b${maxConceded} runs?\\b`, "i"));
      expect(concededAnswer).toMatch(/conceded/i);
    } else {
      expect(concededAnswer).toMatch(/no bowler|can’t answer/i);
    }

    const hinglish = await request(listener, `${match}/ask`, "POST", { question: "Abhi score kya hai?" });
    const hindiScore = await request(listener, `${match}/ask`, "POST", { question: "अभी स्कोर क्या है?" });
    const hindiWickets = await request(listener, `${match}/ask`, "POST", { question: "कितने विकेट गिरे हैं?" });
    expect(hinglish.status).toBe(200);
    expect(hindiScore.status).toBe(200);
    expect(hindiWickets.status).toBe(200);
    expect(jsonObject(hindiScore.body).answer).toBe(jsonObject(hinglish.body).answer);
    expect(jsonObject(hindiWickets.body).answer).toBe(jsonObject(hinglish.body).answer);
    const hindiRefusal = await request(listener, `${match}/ask`, "POST", { question: "मौसम कैसा है?" });
    expect(hindiRefusal.status).toBe(200);
    expect(jsonObject(hindiRefusal.body).answer).toBe("I can’t answer that from the recorded match data.");
  });

  it("X03, X04 and X05 return public summary and authenticated push boundaries", async () => {
    const summaries = await request(listener, `${match}/summaries`);
    expect(summaries.status).toBe(200);
    expect(Array.isArray(jsonObject(summaries.body).summaries)).toBe(true);
    expect((await request(listener, "/api/push/subscribe", "POST", {})).status).toBe(401);
    expect((await request(listener, "/api/push/subscribe", "DELETE", {})).status).toBe(401);
  });
});
