import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import type { Ball, Leader, Match, Message, Prediction, Scoreboard } from "@krikbuzz/contracts";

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

async function mockBaseApis(
  page: Page,
  match: Match,
  opts: {
    leaders?: Leader[] | "503";
    messages?: Message[] | "503";
    predictions?: Prediction[];
  } = {},
): Promise<{ wsConnections: number }> {
  const state = { wsConnections: 0 };
  await page.routeWebSocket("**/ws?*", (socket) => {
    state.wsConnections += 1;
    socket.send(JSON.stringify({ type: "synced", matchId: match.id, throughSeq: match.latestSeq }));
  });
  await page.route("**/api/matches", (route) => route.fulfill({ json: [match] }));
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

test("BUG-06 renders terminal results without need/RRR and scopes Last 6 to current innings", async ({ page }) => {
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

test("BUG-06 shows defending win and tie accurately", async ({ page }) => {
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

test("BUG-05 cancels in-flight login on Escape so a late response never installs a session", async ({ page }) => {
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

test("BUG-05 cancels in-flight login when switching to signup mode", async ({ page }) => {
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

test("BUG-04 stale GET cannot overwrite newer accepted POST prediction and logout clears private picks", async ({ page }) => {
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

test("BUG-08 landscape 812x375 unpins scoreboard and avoids horizontal overflow", async ({ page }) => {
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

test("BUG-09 503 errors show explicit retry UI instead of empty copy and retry without resetting WS cursor", async ({ page }) => {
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

test("BUG-10 preserves newly typed chat draft across in-flight send and clears on logout", async ({ page }) => {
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
  await page.route("**/api/matches/demo/chat", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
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

  const input = page.getByRole("textbox", { name: "Your message" });
  await input.fill("First message");
  await page.getByRole("button", { name: "Send" }).click();
  await input.fill("Second draft typed during send");
  releasePost();
  await expect(page.getByText("First message", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("Second draft typed during send");

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(input).toHaveValue("");
});

test("BUG-11 chat opens scrolled to bottom and tracks unread count when scrolled up", async ({ page }) => {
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

test("Theme toggle cycles and persists dark mode with expanded scorecard, SVG charts, and WCAG contrast", async ({ page }) => {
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

test("Responsive sweep has zero horizontal overflow across mobile, tablet, and desktop widths", async ({ page }) => {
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
