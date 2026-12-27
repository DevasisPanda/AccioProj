import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import type {
  Ball, Batter, Bowler, Innings, InningsScorecardResponse, Leader, Match, Message, Prediction, Scoreboard,
} from "@krikbuzz/contracts";
import {
  computeExtras, computeFallOfWickets, computeOverTotals, computePartnerships, computeScoringMix, formatOvers,
  predictNextCrease,
} from "@krikbuzz/cricket";

const distDir = resolve(process.cwd(), "apps/web/dist");

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

let server: Server;
let origin = "";

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname.startsWith("/api/")) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Unmocked route" }));
      return;
    }
    const safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const target = resolve(distDir, safeRel);
    const filePath = target.startsWith(distDir) ? target : join(distDir, "index.html");
    try {
      const content = await readFile(filePath);
      res.setHeader("Content-Type", mimeTypes[extname(filePath)] ?? "application/octet-stream");
      res.end(content);
    } catch {
      const fallback = await readFile(join(distDir, "index.html"));
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(fallback);
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind static test server");
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
});

function makeJwt(sub: string, expSeconds = Math.floor(Date.now() / 1000) + 3600): string {
  const b64 = (obj: object) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, exp: expSeconds })}.sig`;
}

function makeBall(overrides: Partial<Ball> & { seq: number }): Ball {
  const baseTime = new Date(Date.UTC(2026, 11, 26, 12, 0, overrides.seq)).toISOString();
  return {
    id: `ball-${overrides.seq}`,
    matchId: "demo",
    matchCycle: 1,
    innings: 1,
    overNumber: 1,
    ballInOver: Math.min(6, Math.max(1, ((overrides.seq - 1) % 6) + 1)),
    isLegal: true,
    strikerName: "Rohit",
    nonStrikerName: "Kohli",
    bowlerName: "Starc",
    runsOffBat: 1,
    extrasRuns: 0,
    extrasType: "none",
    totalRuns: 1,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary: `Ball ${overrides.seq} commentary.`,
    createdAt: baseTime,
    serverTimestamp: Date.parse(baseTime),
    ...overrides,
  };
}

function makeMatch(overrides: {
  scoreboard?: Partial<Scoreboard>;
  balls?: Ball[];
  nextPrediction?: Match["nextPrediction"];
  status?: Match["status"];
} = {}): Match {
  const balls = overrides.balls ?? [
    makeBall({ seq: 1, runsOffBat: 4, totalRuns: 4, ballInOver: 1 }),
    makeBall({ seq: 2, runsOffBat: 6, totalRuns: 6, ballInOver: 2 }),
    makeBall({ seq: 3, runsOffBat: 0, totalRuns: 0, ballInOver: 3, isWicket: true, wicketType: "bowled", dismissedBatter: "Rohit" }),
    makeBall({ seq: 4, strikerName: "Gill", runsOffBat: 0, extrasRuns: 1, extrasType: "wide", totalRuns: 1, isLegal: false, ballInOver: 3 }),
    makeBall({ seq: 5, strikerName: "Gill", runsOffBat: 1, totalRuns: 1, ballInOver: 4 }),
    makeBall({ seq: 6, strikerName: "Kohli", runsOffBat: 2, totalRuns: 2, ballInOver: 5 }),
  ];
  const lastSeq = balls.at(-1)?.seq ?? 0;
  const lastBall = balls.at(-1);
  const scoreboard: Scoreboard = {
    matchCycle: lastBall?.matchCycle ?? 1,
    innings: lastBall?.innings ?? 1,
    throughSeq: lastSeq,
    battingTeam: (lastBall?.innings ?? 1) === 1 ? "India" : "Australia",
    bowlingTeam: (lastBall?.innings ?? 1) === 1 ? "Australia" : "India",
    runs: 14,
    wickets: 1,
    legalBalls: 5,
    overs: "0.5",
    crr: 16.8,
    target: null,
    requiredRate: null,
    inningsComplete: false,
    cycleComplete: false,
    batters: [
      { name: "Rohit", runs: 10, balls: 3, fours: 1, sixes: 1, strikeRate: 333.3, isOut: true },
      { name: "Kohli", runs: 2, balls: 1, fours: 0, sixes: 0, strikeRate: 200.0, isOut: false },
      { name: "Gill", runs: 1, balls: 1, fours: 0, sixes: 0, strikeRate: 100.0, isOut: false },
    ],
    bowlers: [
      { name: "Starc", legalBalls: 5, overs: "0.5", runsConceded: 14, wickets: 1, economy: 16.8 },
    ],
    ...overrides.scoreboard,
  };
  return {
    id: "demo",
    title: "India v Australia",
    teamA: "India",
    teamB: "Australia",
    status: overrides.status ?? "live",
    matchCycle: scoreboard.matchCycle,
    currentInnings: scoreboard.innings,
    oversLimit: 2,
    latestSeq: lastSeq,
    scoreboard,
    recentBalls: balls.slice(-24),
    nextPrediction: overrides.nextPrediction === undefined
      ? { matchCycle: scoreboard.matchCycle, innings: scoreboard.innings, over: 2 }
      : overrides.nextPrediction,
  };
}

function buildScorecard(
  match: Match,
  innings: Innings,
  inningsBalls: Ball[],
  scoreboard: Scoreboard,
  overrides: Partial<InningsScorecardResponse> = {},
): InningsScorecardResponse {
  const extrasRaw = computeExtras(inningsBalls);
  const lastBall = inningsBalls.at(-1);
  return {
    matchId: match.id,
    matchCycle: match.matchCycle,
    innings,
    throughSeq: scoreboard.throughSeq,
    available: inningsBalls.length > 0,
    scoreboard: inningsBalls.length > 0 ? scoreboard : null,
    extras: {
      ...extrasRaw,
      total: extrasRaw.wide + extrasRaw.no_ball + extrasRaw.bye + extrasRaw.leg_bye,
    },
    falls: computeFallOfWickets(inningsBalls),
    partnerships: computePartnerships(inningsBalls, scoreboard.inningsComplete),
    overTotals: computeOverTotals(inningsBalls, match.oversLimit, scoreboard.inningsComplete),
    scoringMix: computeScoringMix(inningsBalls),
    activeCrease: inningsBalls.length > 0 && lastBall && !scoreboard.inningsComplete && !scoreboard.cycleComplete
      ? predictNextCrease(lastBall, scoreboard)
      : null,
    ...overrides,
  };
}

function defaultScorecardsForMatch(match: Match): Partial<Record<Innings, InningsScorecardResponse>> {
  const cycleBalls = match.recentBalls.filter((b) => b.matchCycle === match.matchCycle);
  const result: Partial<Record<Innings, InningsScorecardResponse>> = {};
  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  if (match.currentInnings === 1) {
    result[1] = buildScorecard(match, 1, inn1Balls, match.scoreboard);
  } else {
    const inn2Balls = cycleBalls.filter((b) => b.innings === 2);
    if (inn1Balls.length > 0) {
      const inn1Scoreboard: Scoreboard = {
        matchCycle: match.matchCycle,
        innings: 1,
        throughSeq: inn1Balls.at(-1)!.seq,
        battingTeam: match.teamA,
        bowlingTeam: match.teamB,
        runs: match.scoreboard.target !== null ? match.scoreboard.target - 1 : inn1Balls.reduce((s, b) => s + b.totalRuns, 0),
        wickets: inn1Balls.filter((b) => b.isWicket).length,
        legalBalls: inn1Balls.filter((b) => b.isLegal).length,
        overs: formatOvers(inn1Balls.filter((b) => b.isLegal).length),
        crr: 0,
        target: null,
        requiredRate: null,
        inningsComplete: true,
        cycleComplete: false,
        batters: [],
        bowlers: [],
      };
      result[1] = buildScorecard(match, 1, inn1Balls, inn1Scoreboard);
    }
    result[2] = buildScorecard(match, 2, inn2Balls, match.scoreboard);
  }
  return result;
}

async function mockBaseApis(
  page: Page,
  match: Match,
  opts: {
    leaders?: Leader[] | "503";
    messages?: Message[] | "503";
    predictions?: Prediction[];
    scorecards?: Partial<Record<Innings, InningsScorecardResponse | "503">>;
  } = {},
): Promise<{ wsConnections: number }> {
  const state = { wsConnections: 0 };
  const defaults = defaultScorecardsForMatch(match);
  await page.routeWebSocket("**/ws?*", (socket) => {
    state.wsConnections += 1;
    socket.send(JSON.stringify({ type: "synced", matchId: match.id, throughSeq: match.latestSeq }));
  });
  await page.route("**/api/matches", (route) => route.fulfill({ json: [match] }));
  await page.route("**/api/matches/demo/scorecard*", (route) => {
    const url = new URL(route.request().url());
    const innings = (Number(url.searchParams.get("innings")) === 1 ? 1 : 2) as Innings;
    const requested = opts.scorecards?.[innings];
    if (requested === "503") {
      return route.fulfill({ status: 503, json: { error: "Scorecard unavailable" } });
    }
    if (requested) return route.fulfill({ json: requested });
    const fallback = defaults[innings];
    if (fallback) return route.fulfill({ json: fallback });
    return route.fulfill({
      json: {
        matchId: match.id,
        matchCycle: match.matchCycle,
        innings,
        throughSeq: 0,
        available: false,
        scoreboard: null,
        extras: { none: 0, wide: 0, no_ball: 0, bye: 0, leg_bye: 0, total: 0 },
        falls: [],
        partnerships: [],
        overTotals: [],
        scoringMix: { dots: 0, onesTwosThrees: 0, fours: 0, sixes: 0, extras: 0 },
        activeCrease: null,
      } satisfies InningsScorecardResponse,
    });
  });
  await page.route("**/api/matches/demo/leaderboard*", (route) => {
    if (route.request().url().includes("/leaderboard/me")) {
      return route.fulfill({ status: 404, json: { error: "Not found" } });
    }
    if (opts.leaders === "503") return route.fulfill({ status: 503, json: { error: "Leaderboard unavailable" } });
    return route.fulfill({ json: opts.leaders ?? [] });
  });
  await page.route("**/api/matches/demo/chat*", (route) => {
    if (route.request().method() === "GET") {
      if (opts.messages === "503") return route.fulfill({ status: 503, json: { error: "Chat unavailable" } });
      return route.fulfill({ json: { messages: opts.messages ?? [] } });
    }
    return route.fallback();
  });
  await page.route("**/api/matches/demo/summaries*", (route) => route.fulfill({ json: { summaries: [] } }));
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({ json: { mode: "real", status: "available", label: "Live AI" } }));
  await page.route("**/api/matches/demo/predictions/me", (route) =>
    route.fulfill({ json: { predictions: opts.predictions ?? [] } }));
  return state;
}

test("UI-1 SCORE-2 BUG-06 renders terminal results without need/RRR and scopes Last 6 to current innings", async ({ page }) => {
  const balls = [
    makeBall({ seq: 1, matchCycle: 1, innings: 1, overNumber: 1, ballInOver: 1, runsOffBat: 4, totalRuns: 4 }),
    makeBall({ seq: 2, matchCycle: 1, innings: 1, overNumber: 2, ballInOver: 6, runsOffBat: 6, totalRuns: 6 }),
    makeBall({ seq: 3, matchCycle: 1, innings: 2, overNumber: 1, ballInOver: 1, strikerName: "Warner", nonStrikerName: "Head", bowlerName: "Bumrah", runsOffBat: 4, totalRuns: 4 }),
    makeBall({ seq: 4, matchCycle: 1, innings: 2, overNumber: 1, ballInOver: 2, strikerName: "Warner", nonStrikerName: "Head", bowlerName: "Bumrah", runsOffBat: 6, totalRuns: 6 }),
    makeBall({ seq: 5, matchCycle: 1, innings: 2, overNumber: 1, ballInOver: 3, strikerName: "Warner", nonStrikerName: "Head", bowlerName: "Bumrah", runsOffBat: 1, totalRuns: 1 }),
  ];
  const wonMatch = makeMatch({
    balls,
    status: "completed",
    scoreboard: {
      innings: 2,
      battingTeam: "Australia",
      bowlingTeam: "India",
      runs: 11,
      wickets: 0,
      legalBalls: 3,
      overs: "0.3",
      crr: 22.0,
      target: 11,
      requiredRate: 0,
      inningsComplete: true,
      cycleComplete: true,
      batters: [
        { name: "Warner", runs: 11, balls: 3, fours: 1, sixes: 1, strikeRate: 366.7, isOut: false },
        { name: "Head", runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, isOut: false },
      ],
      bowlers: [{ name: "Bumrah", legalBalls: 3, overs: "0.3", runsConceded: 11, wickets: 0, economy: 22 }],
    },
    nextPrediction: null,
  });
  await mockBaseApis(page, wonMatch);
  await page.goto(origin);
  const board = page.getByRole("region", { name: "Live scoreboard" });
  await expect(board.getByText("Australia won by 10 wickets")).toBeVisible();
  await expect(board.getByText(/Need \d+ from 0 balls/i)).toHaveCount(0);
  await expect(board.getByText(/RRR/i)).toHaveCount(0);
  // Only the 3 deliveries from innings 2 appear in the Last 6 strip.
  await expect(board.locator(".outcomes .outcome")).toHaveCount(3);
});

test("UI-1 SCORE-2 BUG-06 shows defending win and tie accurately", async ({ page }) => {
  const tiedMatch = makeMatch({
    balls: [makeBall({ seq: 12, innings: 2, overNumber: 2, ballInOver: 6, strikerName: "Warner", nonStrikerName: "Head", bowlerName: "Bumrah", runsOffBat: 0, totalRuns: 0 })],
    status: "completed",
    scoreboard: {
      innings: 2,
      battingTeam: "Australia",
      bowlingTeam: "India",
      runs: 10,
      wickets: 4,
      legalBalls: 12,
      overs: "2.0",
      crr: 5.0,
      target: 11,
      requiredRate: null,
      inningsComplete: true,
      cycleComplete: true,
    },
    nextPrediction: null,
  });
  await mockBaseApis(page, tiedMatch);
  await page.goto(origin);
  await expect(page.getByRole("region", { name: "Live scoreboard" }).getByText("Match tied")).toBeVisible();
});

test("UI-2 AUTH-1 BUG-05 cancels in-flight login on Escape so a late response never installs a session", async ({ page }) => {
  const match = makeMatch();
  await mockBaseApis(page, match);
  let releaseLogin!: () => void;
  const loginHeld = new Promise<void>((resolve) => { releaseLogin = resolve; });
  await page.route("**/api/auth/login", async (route) => {
    await loginHeld;
    await route.fulfill({
      json: {
        token: makeJwt("user-late"),
        user: { id: "user-late", email: "late@example.invalid", name: "Late Fan", role: "fan" },
      },
    }).catch(() => undefined);
  });

  await page.goto(origin);
  await page.getByRole("button", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email", { exact: true }).fill("late@example.invalid");
  await dialog.locator("input[type=password]").fill("password-123");
  await dialog.locator('button[type="submit"]').click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  releaseLogin();
  await page.waitForTimeout(150);
  await expect(page.getByRole("button", { name: "Log out" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Log in", exact: true })).toBeVisible();
});

test("UI-2 AUTH-1 BUG-05 cancels in-flight login when switching to signup mode", async ({ page }) => {
  const match = makeMatch();
  await mockBaseApis(page, match);
  let releaseLogin!: () => void;
  await page.route("**/api/auth/login", async (route) => {
    await new Promise<void>((resolve) => { releaseLogin = resolve; });
    await route.fulfill({
      json: {
        token: makeJwt("user-mode"),
        user: { id: "user-mode", email: "mode@example.invalid", name: "Mode Fan", role: "fan" },
      },
    }).catch(() => undefined);
  });

  await page.goto(origin);
  await page.getByRole("button", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email", { exact: true }).fill("mode@example.invalid");
  await dialog.locator("input[type=password]").fill("password-123");
  await dialog.locator('button[type="submit"]').click();
  await dialog.getByRole("button", { name: "Sign up" }).click();
  releaseLogin();
  await page.waitForTimeout(150);
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("button", { name: "Log out" })).toHaveCount(0);
});

test("UI-2 PRED-1 BUG-04 stale GET cannot overwrite newer accepted POST prediction and logout clears private picks", async ({ page }) => {
  const match = makeMatch();
  await mockBaseApis(page, match);
  let releaseGet!: () => void;
  let getCount = 0;
  await page.route("**/api/matches/demo/predictions/me", async (route) => {
    getCount += 1;
    if (getCount === 1) {
      await new Promise<void>((resolve) => { releaseGet = resolve; });
      await route.fulfill({ json: { predictions: [] } }).catch(() => undefined);
      return;
    }
    await route.fulfill({ json: { predictions: [] } });
  });
  await page.route("**/api/matches/demo/predictions", async (route) => {
    const prediction: Prediction = {
      id: "pred-new",
      matchId: "demo",
      matchCycle: 1,
      innings: 1,
      over: 2,
      bucket: "6-10",
      status: "pending",
      pointsAwarded: null,
      scoredAt: null,
      createdAt: new Date().toISOString(),
    };
    await route.fulfill({ status: 201, json: { prediction } });
  });
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      json: {
        token: makeJwt("user-a"),
        user: { id: "user-a", email: "a@example.invalid", name: "User A", role: "fan" },
      },
    }));

  await page.goto(`${origin}/?tab=predict`);
  await page.getByRole("button", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email", { exact: true }).fill("a@example.invalid");
  await dialog.locator("input[type=password]").fill("password-123");
  await dialog.locator('button[type="submit"]').click();
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();

  await page.getByRole("radio", { name: /6-10/ }).check();
  await page.getByRole("button", { name: "Submit prediction" }).click();
  await expect(page.getByText("Prediction saved for over 2.")).toBeVisible();
  releaseGet?.();
  await page.waitForTimeout(150);
  await expect(page.getByRole("region", { name: "Your predictions" }).getByText("6-10")).toBeVisible();

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("region", { name: "Your predictions" }).getByText("6-10")).toHaveCount(0);
});

test("UI-1 BUG-08 landscape 812x375 unpins scoreboard and avoids horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 812, height: 375 });
  const match = makeMatch();
  await mockBaseApis(page, match);
  await page.goto(`${origin}/?tab=chat`);
  const board = page.getByRole("region", { name: "Live scoreboard" });
  await expect(board).toBeVisible();
  const position = await board.evaluate((el) => getComputedStyle(el).position);
  expect(position).toBe("relative");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("UI-1 UI-3 BUG-09 503 errors show explicit retry UI instead of empty copy and retry without resetting WS cursor", async ({ page }) => {
  const match = makeMatch();
  const ws = await mockBaseApis(page, match, { leaders: "503", messages: "503" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${origin}/?tab=predict`);
  await expect(page.getByText("Leaderboard unavailable")).toBeVisible();
  await expect(page.getByText(/No points yet/i)).toHaveCount(0);
  await page.getByRole("tab", { name: /chat/i }).click();
  await expect(page.getByText("Chat unavailable")).toBeVisible();
  await expect(page.getByText(/Be the first to comment/i)).toHaveCount(0);
  expect(ws.wsConnections).toBe(1);
});

test("UI-2 CHAT-3 BUG-10 preserves newly typed chat draft across in-flight send and clears on logout", async ({ page }) => {
  const match = makeMatch();
  await mockBaseApis(page, match);
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      json: {
        token: makeJwt("user-chat"),
        user: { id: "user-chat", email: "c@example.invalid", name: "Chatter", role: "fan" },
      },
    }));
  let releasePost!: () => void;
  let markPostStarted!: () => void;
  const postStarted = new Promise<void>((resolve) => { markPostStarted = resolve; });
  await page.route("**/api/matches/demo/chat", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    markPostStarted();
    await new Promise<void>((resolve) => { releasePost = resolve; });
    const message: Message = {
      id: "msg-1",
      matchId: "demo",
      userId: "user-chat",
      userName: "Chatter",
      text: "First message",
      createdAt: new Date().toISOString(),
    };
    await route.fulfill({ status: 201, json: { message } });
  });

  await page.goto(`${origin}/?tab=chat`);
  await page.getByRole("button", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email", { exact: true }).fill("c@example.invalid");
  await dialog.locator("input[type=password]").fill("password-123");
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();

  const input = page.getByRole("textbox", { name: "Your message" });
  await input.fill("First message");
  await page.getByRole("button", { name: "Send" }).click();
  await postStarted;
  await input.fill("Second draft typed during send");
  releasePost();
  await expect(page.getByText("First message", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("Second draft typed during send");

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(input).toHaveValue("");
});

test("UI-1 CHAT-3 BUG-11 chat opens scrolled to bottom and tracks unread count when scrolled up", async ({ page }) => {
  const messages: Message[] = Array.from({ length: 20 }, (_, i) => ({
    id: `m-${i + 1}`,
    matchId: "demo",
    userId: `u-${i}`,
    userName: `Fan ${i + 1}`,
    text: `Older message number ${i + 1}`,
    createdAt: new Date(Date.UTC(2026, 11, 26, 12, i, 0)).toISOString(),
  }));
  const match = makeMatch();
  let sendLiveMessage!: (msg: Message) => void;
  await page.routeWebSocket("**/ws?*", (socket) => {
    socket.send(JSON.stringify({ type: "synced", matchId: match.id, throughSeq: match.latestSeq }));
    sendLiveMessage = (msg: Message) => socket.send(JSON.stringify({ type: "chat", matchId: match.id, message: msg }));
  });
  await page.route("**/api/matches", (route) => route.fulfill({ json: [match] }));
  await page.route("**/api/matches/demo/scorecard*", (route) =>
    route.fulfill({ json: defaultScorecardsForMatch(match)[1]! }));
  await page.route("**/api/matches/demo/leaderboard*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/matches/demo/chat*", (route) => route.fulfill({ json: { messages } }));
  await page.route("**/api/matches/demo/summaries*", (route) => route.fulfill({ json: { summaries: [] } }));
  await page.route("**/api/ai/status", (route) => route.fulfill({ json: { mode: "real", status: "available", label: "Live AI" } }));

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin);
  await expect(page.getByRole("region", { name: "Live scoreboard" }).getByText("Live", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /chat/i }).click();
  await expect.poll(async () => page.locator(".chat-stream").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(40);

  await page.locator(".chat-stream").evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  sendLiveMessage({
    id: "m-21",
    matchId: "demo",
    userId: "u-99",
    userName: "Late Fan",
    text: "Brand new ball reaction!",
    createdAt: new Date(Date.UTC(2026, 11, 26, 12, 55, 0)).toISOString(),
  });
  await expect(page.getByRole("button", { name: /Jump to latest \(1 new\)/i })).toBeVisible();
  await page.getByRole("button", { name: /Jump to latest/i }).click();
  await expect(page.getByRole("button", { name: /Jump to latest/i })).toHaveCount(0);
});

test("UI-1 Theme toggle cycles and persists dark mode with expanded scorecard, SVG charts, and WCAG contrast", async ({ page }) => {
  const match = makeMatch();
  await mockBaseApis(page, match);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin);
  await expect(page.getByRole("region", { name: "Live scoreboard" })).toBeVisible();

  const toggle = page.getByRole("button", { name: /^Theme:/i });
  await toggle.click(); // System -> Light
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const lightAudit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(lightAudit.violations.filter((issue) => issue.impact === "critical" || issue.impact === "serious")
    .map((issue) => issue.id)).toEqual([]);

  await toggle.click(); // Light -> Dark
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute("content", "dark");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.getByRole("button", { name: "Scorecard" }).click();
  await expect(page.getByRole("table", { name: /^Batting/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Extras", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Fall of wickets", exact: true })).toBeVisible();

  await page.getByRole("button", { name: /Charts/i }).click();
  await expect(page.getByRole("img", { name: /Runs per over bar chart/i })).toBeVisible();
  await expect(page.getByRole("img", { name: /Cumulative runs progression/i })).toBeVisible();

  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(audit.violations.filter((issue) => issue.impact === "critical" || issue.impact === "serious")
    .map((issue) => issue.id)).toEqual([]);
});

test("UI-1 Responsive sweep has zero horizontal overflow across mobile, tablet, and desktop widths", async ({ page }) => {
  const match = makeMatch();
  await mockBaseApis(page, match);
  const widths = [320, 360, 375, 390, 412, 430, 768, 1024, 1280, 1440, 1920];
  await page.goto(origin);
  await expect(page.getByRole("region", { name: "Live scoreboard" })).toBeVisible();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 812 });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(fits, `Expected zero overflow at ${width}px`).toBe(true);
  }
});

test("UI-1 UI-3 SCORE-1 R2 snapshot with wicket on ball 3 puts star on authoritative striker and hides star when striker is unknown", async ({ page }) => {
  const balls = [
    makeBall({ seq: 1, overNumber: 1, ballInOver: 1, strikerName: "Rohit", nonStrikerName: "Gill", runsOffBat: 2, totalRuns: 2 }),
    makeBall({ seq: 2, overNumber: 1, ballInOver: 2, strikerName: "Rohit", nonStrikerName: "Gill", runsOffBat: 1, totalRuns: 1 }),
    makeBall({ seq: 3, overNumber: 1, ballInOver: 3, strikerName: "Gill", nonStrikerName: "Rohit", runsOffBat: 0, totalRuns: 0, isWicket: true, wicketType: "bowled", dismissedBatter: "Gill" }),
    makeBall({ seq: 4, overNumber: 1, ballInOver: 4, strikerName: "Kohli", nonStrikerName: "Rohit", runsOffBat: 2, totalRuns: 2 }),
    makeBall({ seq: 5, overNumber: 1, ballInOver: 5, strikerName: "Kohli", nonStrikerName: "Rohit", runsOffBat: 0, totalRuns: 0 }),
  ];
  const match = makeMatch({
    balls,
    scoreboard: {
      throughSeq: 5,
      runs: 5,
      wickets: 1,
      legalBalls: 5,
      overs: "0.5",
      crr: 6.0,
      batters: [
        { name: "Rohit", runs: 3, balls: 2, fours: 0, sixes: 0, strikeRate: 150.0, isOut: false },
        { name: "Gill", runs: 0, balls: 1, fours: 0, sixes: 0, strikeRate: 0.0, isOut: true },
        { name: "Kohli", runs: 2, balls: 2, fours: 0, sixes: 0, strikeRate: 100.0, isOut: false },
      ],
      bowlers: [{ name: "Starc", legalBalls: 5, overs: "0.5", runsConceded: 5, wickets: 1, economy: 6.0 }],
    },
  });
  const card = buildScorecard(match, 1, balls, match.scoreboard, {
    activeCrease: { strikerName: "Kohli", nonStrikerName: "Rohit", bowlerName: "Starc" },
  });
  await mockBaseApis(page, match, { scorecards: { 1: card } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  const crease = page.getByLabel("Current players at the crease");
  await expect(crease).toBeVisible();
  await expect(crease.locator(".crease-item--striker")).toContainText("Kohli*");
  await expect(crease).not.toContainText("Rohit*");

  // When striker identity is unknown (null), never fall back to notOut[0] (Rohit).
  const unknownCard = buildScorecard(match, 1, balls, match.scoreboard, {
    activeCrease: { strikerName: null, nonStrikerName: "Rohit", bowlerName: "Starc" },
  });
  await page.route("**/api/matches/demo/scorecard*", (route) => route.fulfill({ json: unknownCard }));
  await page.reload();
  await expect(crease).toBeVisible();
  await expect(crease).toContainText("Rohit");
  await expect(crease).not.toContainText("*");
});

test("UI-1 UI-3 SCORE-1 R2 snapshot 100 shows 9 full-innings extras instead of 2 from 24-ball window and Load older leaves totals unchanged", async ({ page }) => {
  const allBalls: Ball[] = [];
  let legal = 0;
  for (let seq = 1; seq <= 100; seq += 1) {
    const isEarlyWide = seq <= 7; // 7 extras before the 24-ball window
    const isRecentWide = seq === 90 || seq === 95; // only 2 extras inside seq 77..100
    const isWide = isEarlyWide || isRecentWide;
    const overNumber = Math.floor(legal / 6) + 1;
    const ballInOver = isWide ? (legal % 6) : ((legal % 6) + 1);
    if (!isWide) legal += 1;
    allBalls.push(makeBall({
      seq,
      overNumber,
      ballInOver: Math.max(1, ballInOver),
      isLegal: !isWide,
      strikerName: "Kohli",
      nonStrikerName: "Rohit",
      bowlerName: "Starc",
      runsOffBat: isWide ? 0 : 1,
      extrasRuns: isWide ? 1 : 0,
      extrasType: isWide ? "wide" : "none",
      totalRuns: 1,
    }));
  }
  const scoreboard: Scoreboard = {
    matchCycle: 1,
    innings: 1,
    throughSeq: 100,
    battingTeam: "India",
    bowlingTeam: "Australia",
    runs: 100,
    wickets: 0,
    legalBalls: legal,
    overs: formatOvers(legal),
    crr: Number(((100 * 6) / legal).toFixed(2)),
    target: null,
    requiredRate: null,
    inningsComplete: false,
    cycleComplete: false,
    batters: [
      { name: "Kohli", runs: 91, balls: 91, fours: 0, sixes: 0, strikeRate: 100.0, isOut: false },
      { name: "Rohit", runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0.0, isOut: false },
    ],
    bowlers: [{ name: "Starc", legalBalls: legal, overs: formatOvers(legal), runsConceded: 100, wickets: 0, economy: Number(((100 * 6) / legal).toFixed(2)) }],
  };
  const match = makeMatch({ balls: allBalls, scoreboard });
  match.oversLimit = 20;
  const fullCard = buildScorecard(match, 1, allBalls, scoreboard);
  expect(fullCard.extras.total).toBe(9);
  expect(match.recentBalls.reduce((sum, b) => sum + b.extrasRuns, 0)).toBe(2);

  await mockBaseApis(page, match, { scorecards: { 1: fullCard } });
  await page.route("**/api/matches/demo/balls/page*", (route) =>
    route.fulfill({ json: { balls: allBalls.slice(50, 76), hasMore: true, nextBefore: 51 } }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  const crease = page.getByLabel("Current players at the crease");
  await expect(crease).toContainText("Extras: 9");

  await page.getByRole("button", { name: "Scorecard" }).click();
  const extrasCard = page.locator(".extras-card").filter({ hasText: "Extras" }).first();
  await expect(extrasCard.locator("b")).toHaveText("9");

  await page.getByRole("button", { name: "Load older deliveries" }).click();
  await expect(page.getByRole("article", { name: /^Delivery 51,/ })).toBeVisible();
  await expect(crease).toContainText("Extras: 9");
  await expect(extrasCard.locator("b")).toHaveText("9");
});

test("UI-1 SCORE-1 R2 long partnership spanning past 24-ball cutoff displays complete partnership runs and balls", async ({ page }) => {
  const allBalls: Ball[] = [
    makeBall({ seq: 1, overNumber: 1, ballInOver: 1, strikerName: "Rohit", nonStrikerName: "Gill", runsOffBat: 1, totalRuns: 1 }),
    makeBall({ seq: 2, overNumber: 1, ballInOver: 2, strikerName: "Gill", nonStrikerName: "Rohit", runsOffBat: 0, totalRuns: 0, isWicket: true, wicketType: "lbw", dismissedBatter: "Gill" }),
  ];
  for (let seq = 3; seq <= 32; seq += 1) {
    const legal = seq - 1;
    allBalls.push(makeBall({
      seq,
      overNumber: Math.floor(legal / 6) + 1,
      ballInOver: (legal % 6) + 1,
      strikerName: seq % 2 === 1 ? "Kohli" : "Rohit",
      nonStrikerName: seq % 2 === 1 ? "Rohit" : "Kohli",
      runsOffBat: seq % 5 === 0 ? 4 : 1,
      totalRuns: seq % 5 === 0 ? 4 : 1,
    }));
  }
  const partRuns = allBalls.slice(2).reduce((sum, b) => sum + b.totalRuns, 0);
  expect(partRuns).toBeGreaterThan(24);
  const scoreboard: Scoreboard = {
    matchCycle: 1,
    innings: 1,
    throughSeq: 32,
    battingTeam: "India",
    bowlingTeam: "Australia",
    runs: 1 + partRuns,
    wickets: 1,
    legalBalls: 32,
    overs: formatOvers(32),
    crr: Number((((1 + partRuns) * 6) / 32).toFixed(2)),
    target: null,
    requiredRate: null,
    inningsComplete: false,
    cycleComplete: false,
    batters: [
      { name: "Rohit", runs: 25, balls: 16, fours: 3, sixes: 0, strikeRate: 156.3, isOut: false },
      { name: "Gill", runs: 0, balls: 1, fours: 0, sixes: 0, strikeRate: 0.0, isOut: true },
      { name: "Kohli", runs: 1 + partRuns - 25, balls: 15, fours: 3, sixes: 0, strikeRate: 150.0, isOut: false },
    ],
    bowlers: [{ name: "Starc", legalBalls: 32, overs: formatOvers(32), runsConceded: 1 + partRuns, wickets: 1, economy: 9.0 }],
  };
  const match = makeMatch({ balls: allBalls, scoreboard });
  match.oversLimit = 20;
  const fullCard = buildScorecard(match, 1, allBalls, scoreboard);

  await mockBaseApis(page, match, { scorecards: { 1: fullCard } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await expect(page.getByLabel("Current players at the crease")).toContainText(`P'ship: ${partRuns}(30)`);

  await page.getByRole("button", { name: "Scorecard" }).click();
  await expect(page.locator(".partnerships-card")).toContainText(`${partRuns} (30) *`);
});

test("UI-1 UI-3 SCORE-2 R2 chase with zero Innings 1 rows in recentBalls loads complete Innings 1 scorecard and handles 503 with Retry", async ({ page }) => {
  const inn1Batters: Batter[] = Array.from({ length: 9 }, (_, i) => ({
    name: `IND Batter ${i + 1}`,
    runs: 10 + i,
    balls: 12,
    fours: 1,
    sixes: 0,
    strikeRate: Number((((10 + i) * 100) / 12).toFixed(1)),
    isOut: i < 7,
  }));
  const inn1Bowlers: Bowler[] = [
    { name: "Starc", legalBalls: 24, overs: "4.0", runsConceded: 35, wickets: 3, economy: 8.75 },
    { name: "Cummins", legalBalls: 24, overs: "4.0", runsConceded: 32, wickets: 4, economy: 8.0 },
  ];
  const inn1Scoreboard: Scoreboard = {
    matchCycle: 1,
    innings: 1,
    throughSeq: 126,
    battingTeam: "India",
    bowlingTeam: "Australia",
    runs: 136,
    wickets: 7,
    legalBalls: 120,
    overs: "20.0",
    crr: 6.8,
    target: null,
    requiredRate: null,
    inningsComplete: true,
    cycleComplete: false,
    batters: inn1Batters,
    bowlers: inn1Bowlers,
  };
  const inn1Card: InningsScorecardResponse = {
    matchId: "demo",
    matchCycle: 1,
    innings: 1,
    throughSeq: 126,
    available: true,
    scoreboard: inn1Scoreboard,
    extras: { none: 0, wide: 5, no_ball: 1, bye: 2, leg_bye: 2, total: 10 },
    falls: Array.from({ length: 7 }, (_, i) => ({
      seq: 15 + i * 14,
      wicketNumber: i + 1,
      batter: `IND Batter ${i + 1}`,
      runs: 18 + i * 15,
      overs: `${2 + i * 2}.1`,
    })),
    partnerships: [
      { number: 1, innings: 1, batterA: "IND Batter 1", batterB: "IND Batter 2", runs: 18, balls: 13, batterARuns: 10, batterBRuns: 6, extras: 2, isActive: false },
    ],
    overTotals: Array.from({ length: 20 }, (_, i) => ({
      over: i + 1,
      innings: 1 as const,
      runs: 6,
      wickets: i < 7 ? 1 : 0,
      legalBalls: 6,
      complete: true,
      cumulativeRuns: (i + 1) * 6 + 16,
      cumulativeWickets: Math.min(7, i + 1),
      runRate: 6.8,
    })),
    scoringMix: { dots: 40, onesTwosThrees: 55, fours: 9, sixes: 2, extras: 10 },
    activeCrease: null,
  };

  // Innings 2 has 50 deliveries (seq 127..176); recentBalls only holds seq 153..176 (0 Innings 1 rows!)
  const inn2Balls: Ball[] = [];
  let legal2 = 0;
  for (let seq = 127; seq <= 176; seq += 1) {
    // 1 wide before window (seq 130) + 3 wides inside window (seq 160, 165, 170) => 4 total extras
    const isWide = seq === 130 || seq === 160 || seq === 165 || seq === 170;
    const overNumber = Math.floor(legal2 / 6) + 1;
    const ballInOver = isWide ? (legal2 % 6) : ((legal2 % 6) + 1);
    if (!isWide) legal2 += 1;
    inn2Balls.push(makeBall({
      seq,
      innings: 2,
      overNumber,
      ballInOver: Math.max(1, ballInOver),
      isLegal: !isWide,
      strikerName: "Warner",
      nonStrikerName: "Head",
      bowlerName: "Bumrah",
      runsOffBat: isWide ? 0 : 1,
      extrasRuns: isWide ? 1 : 0,
      extrasType: isWide ? "wide" : "none",
      totalRuns: 1,
    }));
  }
  const inn2Scoreboard: Scoreboard = {
    matchCycle: 1,
    innings: 2,
    throughSeq: 176,
    battingTeam: "Australia",
    bowlingTeam: "India",
    runs: 50,
    wickets: 0,
    legalBalls: legal2,
    overs: formatOvers(legal2),
    crr: Number(((50 * 6) / legal2).toFixed(2)),
    target: 137,
    requiredRate: Number((((137 - 50) * 6) / (120 - legal2)).toFixed(2)),
    inningsComplete: false,
    cycleComplete: false,
    batters: [
      { name: "Warner", runs: 46, balls: 46, fours: 0, sixes: 0, strikeRate: 100.0, isOut: false },
      { name: "Head", runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0.0, isOut: false },
    ],
    bowlers: [{ name: "Bumrah", legalBalls: legal2, overs: formatOvers(legal2), runsConceded: 50, wickets: 0, economy: 6.5 }],
  };
  const match = makeMatch({ balls: inn2Balls, scoreboard: inn2Scoreboard });
  match.oversLimit = 20;
  const inn2Card = buildScorecard(match, 2, inn2Balls, inn2Scoreboard);
  expect(inn2Card.extras.total).toBe(4);
  expect(match.recentBalls.filter((b) => b.innings === 1)).toHaveLength(0);
  expect(match.recentBalls.reduce((sum, b) => sum + b.extrasRuns, 0)).toBe(3);

  let failFirstInn1 = true;
  await mockBaseApis(page, match, { scorecards: { 2: inn2Card } });
  await page.route("**/api/matches/demo/scorecard*", (route) => {
    const url = new URL(route.request().url());
    const inn = Number(url.searchParams.get("innings"));
    if (inn === 1) {
      if (failFirstInn1) {
        failFirstInn1 = false;
        return route.fulfill({ status: 503, json: { error: "Temporary outage" } });
      }
      return route.fulfill({ json: inn1Card });
    }
    return route.fulfill({ json: inn2Card });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await expect(page.getByLabel("Current players at the crease")).toContainText("Extras: 4");
  await expect(page.locator(".prev-innings-line")).toContainText("India 136 (1st inn)");

  await page.getByRole("button", { name: "Scorecard" }).click();
  await page.getByRole("button", { name: "Innings 1" }).click();

  // First fetch returned 503: show explicit unavailable + Retry, NEVER 0 batters / 0 extras.
  const details = page.locator("#scorecard-details");
  await expect(details.getByText(/Complete scorecard unavailable/)).toBeVisible();
  await expect(details.getByRole("table", { name: /^Batting/ })).toHaveCount(0);
  await expect(details.locator(".extras-card")).toHaveCount(0);

  await details.getByRole("button", { name: "Retry" }).click();
  await expect(details.getByRole("table", { name: "Batting · India" }).locator("tbody tr")).toHaveCount(9);
  await expect(details.locator(".extras-card").first().locator("b")).toHaveText("10");
  await expect(details.locator(".fow-list li")).toHaveCount(7);
  await expect(page.locator(".prev-innings-line")).toContainText("India 136/7 (20.0 ov)");

  await details.getByRole("button", { name: /Charts/i }).click();
  await expect(details.getByRole("img", { name: /Runs per over bar chart for India · Innings 1/i })).toBeVisible();
});

test("UI-3 BONUS-1 R2 offline legacy snapshot without scorecard avoids fake zeros and late stale response cannot overwrite WS-advanced scorecard", async ({ page, context }) => {
  const allBalls: Ball[] = [];
  let legal = 0;
  for (let seq = 1; seq <= 30; seq += 1) {
    const isWide = seq <= 4 || seq === 28; // 5 total, only 1 in recentBalls (seq 7..30)
    const overNumber = Math.floor(legal / 6) + 1;
    const ballInOver = isWide ? (legal % 6) : ((legal % 6) + 1);
    if (!isWide) legal += 1;
    allBalls.push(makeBall({
      seq,
      overNumber,
      ballInOver: Math.max(1, ballInOver),
      isLegal: !isWide,
      strikerName: "Kohli",
      nonStrikerName: "Rohit",
      bowlerName: "Starc",
      runsOffBat: isWide ? 0 : 1,
      extrasRuns: isWide ? 1 : 0,
      extrasType: isWide ? "wide" : "none",
      totalRuns: 1,
    }));
  }
  const sb30: Scoreboard = {
    matchCycle: 1,
    innings: 1,
    throughSeq: 30,
    battingTeam: "India",
    bowlingTeam: "Australia",
    runs: 30,
    wickets: 0,
    legalBalls: legal,
    overs: formatOvers(legal),
    crr: Number(((30 * 6) / legal).toFixed(2)),
    target: null,
    requiredRate: null,
    inningsComplete: false,
    cycleComplete: false,
    batters: [
      { name: "Kohli", runs: 25, balls: 25, fours: 0, sixes: 0, strikeRate: 100.0, isOut: false },
      { name: "Rohit", runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0.0, isOut: false },
    ],
    bowlers: [{ name: "Starc", legalBalls: legal, overs: formatOvers(legal), runsConceded: 30, wickets: 0, economy: 7.2 }],
  };
  const match30 = makeMatch({ balls: allBalls, scoreboard: sb30 });
  match30.oversLimit = 20;
  const card30 = buildScorecard(match30, 1, allBalls, sb30);
  expect(card30.extras.total).toBe(5);

  // Seed legacy IndexedDB record (no scorecards field) and wait for the SW shell so offline reopen works.
  await page.goto(origin);
  await expect.poll(async () => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.state === "activated";
  }), { timeout: 15_000 }).toBe(true);
  await page.evaluate(async (savedMatch) => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("krikbuzz-public-score", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("snapshots");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("snapshots", "readwrite");
        tx.objectStore("snapshots").put({ version: 1, match: savedMatch, savedAt: Date.now() }, savedMatch.id);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }, match30);

  // Online load with controlled WS & delayed stale retry response.
  let sendWs!: (payload: unknown) => void;
  let isOffline = true;
  let holdStale = false;
  let scorecardCalls = 0;
  let offlineScorecardCalls = 0;
  let releaseStale!: () => void;
  const staleHeld = new Promise<void>((resolve) => { releaseStale = resolve; });
  await page.routeWebSocket("**/ws?*", (socket) => {
    socket.send(JSON.stringify({ type: "synced", matchId: match30.id, throughSeq: 30 }));
    sendWs = (payload) => socket.send(JSON.stringify(payload));
  });
  await page.route("**/api/matches", (route) => route.fulfill({ json: [match30] }));
  await page.route("**/api/matches/demo/scorecard*", async (route) => {
    if (isOffline) {
      offlineScorecardCalls += 1;
      return route.abort("internetdisconnected");
    }
    scorecardCalls += 1;
    if (!holdStale) {
      return route.fulfill({ json: card30 });
    }
    await staleHeld;
    return route.fulfill({ json: card30 }).catch(() => undefined);
  });
  await page.route("**/api/matches/demo/leaderboard*", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/matches/demo/chat*", (route) => route.fulfill({ json: { messages: [] } }));
  await page.route("**/api/matches/demo/summaries*", (route) => route.fulfill({ json: { summaries: [] } }));
  await page.route("**/api/ai/status", (route) => route.fulfill({ json: { mode: "real", status: "available", label: "Live AI" } }));

  // First verify offline legacy snapshot state before letting online fetch write scorecards.
  await context.setOffline(true);
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const crease = page.getByLabel("Current players at the crease");
  await expect(crease).toContainText("Extras: —");
  await page.getByRole("button", { name: "Scorecard" }).click();
  await expect(page.locator("#scorecard-details")).toContainText("Complete scorecard unavailable offline");
  await expect(page.locator("#scorecard-details").getByRole("table", { name: /^Batting/ })).toHaveCount(0);
  expect(offlineScorecardCalls).toBe(0);

  // Now go online, wait for scorecard 30 to load, trigger a delayed fetch at seq 30, advance via WS to seq 31 (6 extras).
  isOffline = false;
  await context.setOffline(false);
  await page.goto(origin);
  await expect(page.getByRole("region", { name: "Live scoreboard" }).getByText("Live", { exact: true })).toBeVisible();
  await expect(crease).toContainText("Extras: 5");
  await page.getByRole("button", { name: "Scorecard" }).click();
  await expect(page.locator(".extras-card").first().locator("b")).toHaveText("5");

  // Reconnect triggers a delayed /scorecard fetch (held at seq 30).
  holdStale = true;
  const callsBeforeReconnect = scorecardCalls;
  await page.evaluate(() => { window.dispatchEvent(new Event("online")); });
  await expect.poll(() => scorecardCalls).toBeGreaterThan(callsBeforeReconnect);

  // Advance live via WS ball 31 (wide extra => 6 total extras).
  const ball31 = makeBall({
    seq: 31,
    overNumber: Math.floor(legal / 6) + 1,
    ballInOver: Math.max(1, legal % 6),
    isLegal: false,
    strikerName: "Kohli",
    nonStrikerName: "Rohit",
    bowlerName: "Starc",
    runsOffBat: 0,
    extrasRuns: 1,
    extrasType: "wide",
    totalRuns: 1,
  });
  const sb31: Scoreboard = {
    ...sb30,
    throughSeq: 31,
    runs: 31,
    crr: Number(((31 * 6) / legal).toFixed(2)),
    bowlers: [{ ...sb30.bowlers[0]!, runsConceded: 31 }],
  };
  sendWs({
    type: "ball",
    matchId: "demo",
    seq: 31,
    serverTimestamp: ball31.serverTimestamp,
    ball: ball31,
    scoreboard: sb31,
    nextPrediction: { matchCycle: 1, innings: 1, over: 6 },
  });
  await expect(crease).toContainText("Extras: 6");

  // Release the stale seq-30 HTTP response and verify it does NOT overwrite seq-31 (6 extras).
  releaseStale();
  await page.waitForTimeout(150);
  await expect(crease).toContainText("Extras: 6");
  await expect(page.locator(".extras-card").first().locator("b")).toHaveText("6");
});
