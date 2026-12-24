import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { demo, startListener, type Listener } from "../contract/harness.js";

let listener: Listener;

test.beforeAll(async () => { listener = await startListener(true); });
test.afterAll(async () => { await listener?.close(); });

const scoreboard = (page: Page) => page.getByRole("region", { name: "Live scoreboard" });
const deliveries = (page: Page) => page.getByRole("article", { name: /^Delivery \d+, ball / });

async function waitForScore(page: Page): Promise<void> {
  await expect(scoreboard(page)).toBeVisible({ timeout: 15_000 });
  await expect(scoreboard(page).getByText("Live", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(deliveries(page).first()).toBeVisible();
}

async function latestSeq(page: Page): Promise<number> {
  const label = await deliveries(page).first().getAttribute("aria-label");
  const value = label?.match(/^Delivery (\d+)/)?.[1];
  return Number(value);
}

test("UI-1 mobile scoreboard and commentary fit the viewport and update", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(listener.origin);
  await waitForScore(page);
  const before = await latestSeq(page);
  await expect.poll(() => latestSeq(page), { timeout: 7000 }).toBeGreaterThan(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Highlights" })).toBeVisible();
  await page.getByRole("button", { name: "Highlights" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Highlights" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "All balls" }).click();
  await expect(page.getByRole("button", { name: "All balls" })).toHaveAttribute("aria-pressed", "true");
  const scorecard = page.getByRole("button", { name: "Scorecard" });
  await scorecard.focus();
  await page.keyboard.press("Enter");
  await expect(scorecard).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("table", { name: /^Batting/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(scorecard).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("tab", { name: "Live feed" }).focus();
  await page.keyboard.press("ArrowRight");
  const predict = page.getByRole("tab", { name: "Predict" });
  await expect(predict).toBeFocused();
  await expect(predict).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(page.getByRole("tab", { name: "Live feed" })).toBeFocused();
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(audit.violations.filter(issue => issue.impact === "critical" || issue.impact === "serious")
    .map(issue => issue.id)).toEqual([]);
});

test("UI-1 desktop score and commentary fit the 1440 px layout", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(listener.origin);
  await waitForScore(page);
  await expect(page.getByRole("heading", { name: "Match commentary" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("UI-3 a forced mobile socket disconnect resumes without missing or duplicated delivery IDs", async ({ page }) => {
  let active: [WebSocketRoute, WebSocketRoute] | undefined;
  let networkRestored = false;
  const replayCursors: number[] = [];
  const close = { code: 4001, reason: "Reconnect test" };
  await page.routeWebSocket("**/ws?*", async socket => {
    if (!active) {
      const upstream = socket.connectToServer();
      active = [socket, upstream];
      return;
    }
    if (!networkRestored) { await socket.close(close); return; }
    replayCursors.push(Number(new URL(socket.url()).searchParams.get("since")));
    socket.connectToServer();
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(listener.origin);
  await waitForScore(page);
  const previous = await latestSeq(page);
  expect(active).toBeDefined();
  await Promise.all(active!.map(socket => socket.close(close)));
  await expect(scoreboard(page).getByText("Reconnecting", { exact: true })).toBeVisible();
  let missedThrough = previous;
  await expect.poll(async () => {
    missedThrough = Number((await demo(listener)).latestSeq);
    return missedThrough;
  }, { timeout: 10_000 }).toBeGreaterThan(previous + 1);
  networkRestored = true;
  await expect(scoreboard(page).getByText("Live", { exact: true })).toBeVisible({ timeout: 12_000 });
  expect(replayCursors).toContain(previous);
  await expect.poll(() => latestSeq(page)).toBeGreaterThanOrEqual(missedThrough);
  const labels = await deliveries(page).evaluateAll(nodes =>
    nodes.map(element => Number(element.getAttribute("aria-label")?.match(/^Delivery (\d+)/)?.[1])));
  const newest = Math.max(...labels);
  for (let seq = previous + 1; seq <= newest; seq++) {
    expect(labels.filter(value => value === seq)).toHaveLength(1);
  }
});

test("UI-2 guests can ask a grounded question and receive an explicit unsupported-data answer", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(listener.origin);
  await waitForScore(page);
  await page.getByRole("tab", { name: /Ask/i }).click();
  const input = page.getByRole("textbox", { name: "Your question" });
  await expect(input).toBeVisible();
  await input.fill("What is the weather at the stadium?");
  await page.getByRole("button", { name: /Ask the match/i }).click();
  await expect(page.getByText(/can.t answer that from the recorded match data/i)).toBeVisible();
  await input.fill("Who is the top scorer?");
  await page.getByRole("button", { name: /Ask the match/i }).click();
  await expect(page.getByText(/leads with \d+ runs|are tied with \d+ runs|No batter has faced/i)).toBeVisible();
});

test("UI-2 fan registers, predicts, chats, and logs out without exposing admin controls", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(listener.origin);
  await waitForScore(page);
  const login = page.getByRole("button", { name: "Log in" });
  await login.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(login).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Sign up" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Browser Fan");
  await dialog.getByLabel("Email", { exact: true }).fill(`browser-${randomUUID()}@example.invalid`);
  await dialog.locator("input[type=password]").fill("Browser test password 84");
  await dialog.getByRole("button", { name: "Create account" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Simulate next ball" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Predict" }).click();
  await expect(async () => {
    await page.getByRole("radio", { name: /6-10/ }).check({ timeout: 1000 });
    await page.getByRole("button", { name: "Submit prediction" }).click({ timeout: 1000 });
    await expect(page.getByText(/Prediction saved for over|^Prediction saved$/).first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 12_000 });
  const predictionList = page.getByRole("region", { name: "Your predictions" });
  await expect(predictionList.getByText("6-10")).toBeVisible();
  await page.getByRole("tab", { name: /chat/i }).click();
  await page.getByRole("textbox", { name: "Your message" }).fill("What a terrible shot!");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("What a terrible shot!", { exact: true }).last()).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(login).toBeVisible();
});

test("BONUS-1 a closed scorecard tab reopens offline and then reconnects", async ({ page, context }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(listener.origin);
  await waitForScore(page);
  const before = await latestSeq(page);
  await expect.poll(async () => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.state === "activated";
  }), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => latestSeq(page), { timeout: 7000 }).toBeGreaterThan(before);
  const saved = await latestSeq(page);
  await expect.poll(async () => page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open("krikbuzz-public-score", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const get = db.transaction("snapshots").objectStore("snapshots").get("demo");
      get.onsuccess = () => { resolve(get.result?.match.latestSeq ?? 0); db.close(); };
      get.onerror = () => { reject(get.error); db.close(); };
    };
  }))).toBeGreaterThanOrEqual(saved);
  expect(await page.evaluate(async () => {
    const shells = await caches.keys();
    const requests = (await Promise.all(shells.map(async name => (await caches.open(name)).keys()))).flat();
    return requests.length > 0 && requests.every(request => !new URL(request.url).pathname.startsWith("/api/"));
  })).toBe(true);
  await page.close();
  const offlinePage = await context.newPage();
  await offlinePage.setViewportSize({ width: 375, height: 812 });
  await context.setOffline(true);
  try {
    await offlinePage.goto(listener.origin, { waitUntil: "domcontentloaded" });
    await expect(scoreboard(offlinePage).getByText("Offline snapshot", { exact: true })).toBeVisible({ timeout: 12_000 });
    expect(await latestSeq(offlinePage)).toBeGreaterThanOrEqual(saved);
    await offlinePage.getByRole("tab", { name: "Predict" }).click();
    await expect(offlinePage.getByRole("button", { name: "Log in to predict" })).toBeDisabled();
    await offlinePage.getByRole("tab", { name: "Live feed" }).click();
  } finally {
    await context.setOffline(false);
  }
  await waitForScore(offlinePage);
});
