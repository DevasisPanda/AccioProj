import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";

interface Ball {
  seq: number;
  matchId: string;
  serverTimestamp: number;
}

interface Sample {
  clientId: number;
  seq: number;
  matchId: string;
  serverTimestamp: number;
  receivedAtMs: number;
  phase: "replay" | "live";
  latencyMs: number;
}

interface Reconnect {
  clientId: number;
  disconnectedAt: number;
  resumedAt: number;
  lastApplied: number;
  syncHead: number;
  expectedSeqs: number[];
  observedSeqs: number[];
  gaps: number;
  duplicates: number;
  outOfOrder: number;
}

const CLIENT_COUNT = 50;
const DROP_COUNT = 10;
const FIRST_WINDOW = 30;
const FINAL_WINDOW = 10;
const OFFLINE_MS = 15_000;
const SIMULATOR_WINDOW_MS = 60_000;
const MATCH = "demo";
let origin = new URL(process.env.BASE_URL ?? "http://localhost:3000");
const scalePeer = process.env.SCALE_PEER_URL ? new URL(process.env.SCALE_PEER_URL) : undefined;
const runId = process.env.VERIFICATION_RUN_ID ?? randomUUID();

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchJson(path: string): Promise<{ data: unknown; instanceId?: string }> {
  const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200, `GET ${path} status`);
  const instanceId = response.headers.get("x-krikbuzz-instance")?.trim() || undefined;
  return { data: await response.json(), instanceId };
}

async function http(path: string): Promise<unknown> {
  return (await fetchJson(path)).data;
}

function object(value: unknown): Record<string, unknown> {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), "Expected JSON object");
  return value as Record<string, unknown>;
}

function seqOf(value: unknown): number {
  assert(typeof value === "number" && Number.isSafeInteger(value) && value >= 0, "Invalid delivery cursor");
  return value;
}

function readBall(value: unknown): Ball {
  const ball = object(value);
  assert.equal(ball.matchId, MATCH, "Wrong room");
  assert(typeof ball.serverTimestamp === "number" && Number.isSafeInteger(ball.serverTimestamp),
    "Missing original server timestamp");
  return { seq: seqOf(ball.seq), matchId: MATCH, serverTimestamp: ball.serverTimestamp };
}

async function head(): Promise<number> {
  const matches = await http("/api/matches");
  assert(Array.isArray(matches), "Expected match list");
  const demo = matches.map(object).find(match => match.id === MATCH);
  assert(demo, "The demo match must be present");
  assert.equal(demo.status, "live");
  return seqOf(demo.latestSeq);
}

async function history(since: number, through: number): Promise<Ball[]> {
  const result = object(await http(`/api/matches/${MATCH}/balls?since=${since}`));
  assert(Array.isArray(result.balls), "Expected ball history");
  const rows = result.balls.map(readBall).filter(ball => ball.seq <= through);
  let expected = since + 1;
  for (const ball of rows) {
    assert.equal(ball.seq, expected++, "Hole or duplicate in durable history");
  }
  assert.equal(rows.length, through - since, "History missing expected committed deliveries");
  return rows;
}

async function until<T>(check: () => Promise<T | false>, timeoutMs: number): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const result = await check();
    if (result !== false) return result;
    await sleep(150);
  }
  throw new Error("Timed out waiting for the independent history head");
}

async function advanceFrom(start: number, count: number): Promise<number> {
  return until(async () => {
    const current = await head();
    return current >= start + count ? current : false;
  }, (count + 2) * 3_000 + 5_000);
}

class Client {
  readonly samples: Sample[] = [];
  readonly failures: string[] = [];
  readonly upstreams: string[] = [];
  readonly backendInstances: (string | undefined)[] = [];
  cursor = 0;
  socket?: WebSocket;
  private intentional = false;

  constructor(readonly id: number) {}

  connect(since: number, upstream = origin): Promise<number> {
    this.cursor = since;
    this.intentional = false;
    const attemptIndex = this.upstreams.length;
    this.upstreams.push(upstream.origin);
    this.backendInstances.push(undefined);
    const url = new URL("/ws", upstream);
    url.protocol = upstream.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("matchId", MATCH);
    url.searchParams.set("since", String(since));
    let synchronized = false;
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.socket = socket;
      const timeout = setTimeout(() => {
        socket.terminate();
        reject(new Error(`Client ${this.id} did not synchronize`));
      }, 15_000);
      function clearDeadline(): void { clearTimeout(timeout); }
      socket.on("upgrade", (res) => {
        const rawHeader = res.headers["x-krikbuzz-instance"];
        const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
        this.backendInstances[attemptIndex] = value?.trim() || undefined;
      });
      socket.on("message", (raw) => {
        const receivedAtMs = Date.now();
        try {
          const event = object(JSON.parse(raw.toString()));
          assert.equal(event.matchId, MATCH, "Mismatched room event");
          if (event.type === "ball") {
            const ball = readBall(event.ball);
            const seq = seqOf(event.seq);
            assert.equal(seq, ball.seq, "Envelope and nested cursor mismatch");
            assert.equal(object(event.scoreboard).throughSeq, seq, "Incorrect historical score cursor");
            assert.equal(event.serverTimestamp, ball.serverTimestamp, "Rewritten ball timestamp");
            this.samples.push({
              seq, matchId: MATCH, clientId: this.id,
              serverTimestamp: ball.serverTimestamp, receivedAtMs,
              phase: synchronized ? "live" : "replay",
              latencyMs: receivedAtMs - ball.serverTimestamp,
            });
            if (seq !== this.cursor + 1) this.failures.push(`Cursor ${seq} after ${this.cursor}`);
            this.cursor = Math.max(this.cursor, seq);
          } else if (event.type === "synced") {
            assert.equal(event.throughSeq, this.cursor, "Sync marker skipped a delivery");
            if (synchronized) return;
            synchronized = true;
            clearDeadline();
            resolve(this.cursor);
          }
        } catch {
          // Do not emit raw socket frames into test evidence.
          this.failures.push("Invalid match frame or ordering metadata");
          if (!synchronized) {
            clearDeadline();
            reject(new Error(`Client ${this.id} received an invalid frame`));
          }
        }
      });
      socket.on("error", () => {
        this.failures.push("Unexpected socket error");
        clearDeadline();
        reject(new Error(`Client ${this.id} socket error`));
      });
      socket.on("close", () => {
        if (!this.intentional) this.failures.push("Unexpected socket close");
        if (!synchronized) {
          clearDeadline();
          reject(new Error(`Client ${this.id} closed before sync`));
        }
      });
    });
  }

  async disconnect(): Promise<void> {
    this.intentional = true;
    const socket = this.socket;
    if (!socket || socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>(resolve => {
      const timeout = setTimeout(() => { socket.terminate(); resolve(); }, 1000);
      socket.once("close", () => { clearTimeout(timeout); resolve(); });
      socket.close(1000);
    });
  }

  terminate(): void {
    this.intentional = true;
    this.socket?.terminate();
  }
}

function nearestRank(values: number[], fraction: number): number {
  return values[Math.max(0, Math.ceil(values.length * fraction) - 1)]!;
}

function csv(samples: Sample[]): string {
  const columns = ["clientId", "matchId", "seq", "serverTimestamp", "receivedAtMs", "phase", "latencyMs"] as const;
  return ["runId," + columns.join(","), ...samples.map(sample =>
    [runId, ...columns.map(column => sample[column])].join(","))].join("\n");
}

async function runCadence(): Promise<void> {
  const outputDir = process.env.VERIFY_REALTIME_OUT ?? join("artifacts", "realtime", runId);
  await mkdir(outputDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const start = await head();
  const firstHead = await advanceFrom(start, 1);
  const initial = await history(start, firstHead);
  const first = initial[0]!;
  let rows = initial;
  let end = firstHead;
  let cadenceError = "";
  try {
    await until(async () => {
      const current = await head();
      if (current > end) {
        rows.push(...await history(end, current));
        end = current;
      }
      const latest = rows.at(-1)!;
      return latest.serverTimestamp - first.serverTimestamp >= SIMULATOR_WINDOW_MS;
    }, SIMULATOR_WINDOW_MS + 10_000);
  } catch {
    cadenceError = "The simulator did not complete a 60-second measurement window";
  }
  const maxBallGapMs = Math.max(0, ...rows.slice(1).map((row, index) => row.serverTimestamp - rows[index]!.serverTimestamp));
  const durationMs = rows.at(-1)!.serverTimestamp - first.serverTimestamp;
  if (!cadenceError && maxBallGapMs > 3000) cadenceError = "A stored delivery gap exceeded three seconds";
  const status = cadenceError ? "fail" : "pass";
  await Promise.all([
    writeFile(join(outputDir, "report.json"), JSON.stringify({ runId, target: origin.origin, status, startedAt,
      finishedAt: new Date().toISOString(), start, end, durationMs, maxBallGapMs, reason: cadenceError,
      gates: { "SIM-1": status } }, null, 2), "utf8"),
    writeFile(join(outputDir, "history.json"), JSON.stringify(rows), "utf8"),
  ]);
  console.log(`Simulator cadence: ${status}, ${rows.length} consecutive deliveries over ${durationMs}ms; max gap ${maxBallGapMs}ms`);
  if (cadenceError) process.exitCode = 1;
}

async function run(): Promise<void> {
  assert(["http:", "https:"].includes(origin.protocol) && !origin.username && !origin.password
    && origin.pathname === "/" && !origin.search && !origin.hash, "BASE_URL must contain only a valid HTTP(S) origin");
  if (scalePeer) {
    assert(["http:", "https:"].includes(scalePeer.protocol) && !scalePeer.username && !scalePeer.password
      && scalePeer.pathname === "/" && !scalePeer.search && !scalePeer.hash && scalePeer.origin !== origin.origin,
    "SCALE_PEER_URL must be a distinct HTTP(S) origin");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  const suppliedUncertainty = process.env.CLOCK_UNCERTAINTY_MS?.trim();
  const clockUncertainty = local ? 0 : suppliedUncertainty ? Number(suppliedUncertainty) : NaN;
  const outputDir = process.env.VERIFY_REALTIME_OUT ?? join("artifacts", "realtime", runId);
  await mkdir(outputDir, { recursive: true });
  const clients = Array.from({ length: CLIENT_COUNT }, (_, i) => new Client(i + 1));
  const httpInstances = new Set<string>();
  const reconnects: Reconnect[] = [];
  const expectedPairs: [number, number][] = [];
  let durableHistory: Ball[] = [];
  let report: Record<string, unknown> = { runId, target: origin.origin, status: "fail", startedAt: new Date().toISOString() };
  try {
    const health = await fetchJson("/api/health");
    if (health.instanceId) httpInstances.add(health.instanceId);
    assert.deepEqual(health.data, { status: "ok" });
    const matchesResponse = await fetchJson("/api/matches");
    if (matchesResponse.instanceId) httpInstances.add(matchesResponse.instanceId);
    assert(Array.isArray(matchesResponse.data), "Expected match list");
    const demo = matchesResponse.data.map(object).find(match => match.id === MATCH);
    assert(demo, "The demo match must be present");
    assert.equal(demo.status, "live");
    const initial = seqOf(demo.latestSeq);
    const firstUpstream = (id: number) => scalePeer && id % 2 === 0 ? scalePeer : origin;
    const returnUpstream = (id: number) => scalePeer && id % 2 !== 0 ? scalePeer : origin;
    await Promise.all(clients.map(client => client.connect(initial, firstUpstream(client.id))));
    const start = await head();
    const firstEnd = await advanceFrom(start, FIRST_WINDOW);
    await until(async () => clients.every(client => client.cursor >= firstEnd) ? true : false, 1500);
    const drop = clients.slice(CLIENT_COUNT - DROP_COUNT);
    await Promise.all(drop.map(client => client.disconnect()));
    const disconnectedAt = Date.now();
    const offlineStarted = performance.now();
    const cursors = drop.map(client => client.cursor);
    const sampleOffsets = drop.map(client => client.samples.length);
    await sleep(OFFLINE_MS);
    assert(performance.now() - offlineStarted >= OFFLINE_MS, "Offline window shorter than fifteen seconds");
    const resumedAt = Date.now();
    const syncHeads = await Promise.all(drop.map((client, i) => client.connect(cursors[i]!, returnUpstream(client.id))));
    await Promise.all(drop.map(async (client, i) => {
      const lastApplied = cursors[i]!;
      const syncHead = syncHeads[i]!;
      const oracle = await history(lastApplied, syncHead);
      const observedSeqs = client.samples.slice(sampleOffsets[i]).filter(row => row.phase === "replay").map(row => row.seq);
      const expectedSeqs = oracle.map(row => row.seq);
      const unique = new Set(observedSeqs);
      reconnects.push({
        clientId: client.id, disconnectedAt, resumedAt, lastApplied, syncHead,
        expectedSeqs, observedSeqs, gaps: expectedSeqs.filter(seq => !unique.has(seq)).length,
        duplicates: observedSeqs.length - unique.size,
        outOfOrder: observedSeqs.filter((seq, index) => index > 0 && seq <= observedSeqs[index - 1]!).length,
      });
    }));
    const finalStart = await head();
    const end = await advanceFrom(finalStart, FINAL_WINDOW);
    await sleep(1200); // Grace for late frames, retaining their actual latency.
    const oracle = durableHistory = await history(start, end);
    const historyBySeq = new Map(oracle.map(ball => [ball.seq, ball]));
    const sampleMatrix = new Map<string, Sample>();
    let duplicatePairs = 0;
    let unexpectedPairs = 0;
    let missingPairs = 0;
    let invalidTimestamp = 0;
    for (const client of clients) {
      const recovery = reconnects.find(row => row.clientId === client.id);
      const expected = oracle.filter(ball => !recovery || ball.seq <= recovery.lastApplied || ball.seq > recovery.syncHead);
      for (const ball of expected) expectedPairs.push([client.id, ball.seq]);
      const expectedSeqs = new Set(expected.map(ball => ball.seq));
      for (const sample of client.samples) {
        if (sample.phase !== "live" || sample.seq <= start || sample.seq > end) continue;
        const key = `${client.id}:${sample.seq}`;
        if (sampleMatrix.has(key)) duplicatePairs++;
        sampleMatrix.set(key, sample);
        if (!expectedSeqs.has(sample.seq)) unexpectedPairs++;
        if (sample.serverTimestamp !== historyBySeq.get(sample.seq)?.serverTimestamp) invalidTimestamp++;
      }
      missingPairs += expected.filter(ball => !sampleMatrix.has(`${client.id}:${ball.seq}`)).length;
    }
    const liveSamples = clients.flatMap(client => client.samples).filter(sample =>
      sample.phase === "live" && sample.seq > start && sample.seq <= end);
    const latencies = liveSamples.map(sample => sample.latencyMs).sort((a, b) => a - b);
    const maxBallGapMs = Math.max(0, ...oracle.slice(1).map((row, i) => row.serverTimestamp - oracle[i]!.serverTimestamp));
    const reconnectPassed = reconnects.length === DROP_COUNT && reconnects.every(row =>
      row.expectedSeqs.length > 0 && row.resumedAt - row.disconnectedAt >= OFFLINE_MS
      && JSON.stringify(row.observedSeqs) === JSON.stringify(row.expectedSeqs));
    const worst = liveSamples.reduce<Sample | undefined>((result, sample) =>
      !result || sample.latencyMs > result.latencyMs ? sample : result, undefined);
    const latencySummary = {
      expectedPairs: expectedPairs.length, observedPairs: liveSamples.length, uniquePairs: sampleMatrix.size,
      missingPairs, duplicatePairs, unexpectedPairs, invalidTimestamp, minMs: latencies[0],
      medianMs: nearestRank(latencies, 0.5), p95Ms: nearestRank(latencies, 0.95),
      p99Ms: nearestRank(latencies, 0.99), maxMs: latencies.at(-1), worstClient: worst?.clientId,
      worstSeq: worst?.seq, clockUncertaintyMs: clockUncertainty, maxBallGapMs,
    };
    const timingInconclusive = !Number.isFinite(clockUncertainty) || clockUncertainty < 0
      || latencies.some(value => value < 0)
      || (latencySummary.maxMs ?? Infinity) + clockUncertainty >= 1000 && (latencySummary.maxMs ?? Infinity) < 1000;
    const attendancePassed = !clients.some(client => client.failures.length)
      && !missingPairs && !duplicatePairs && !unexpectedPairs && !invalidTimestamp
      && liveSamples.length === expectedPairs.length && latencies.length > 0
      && oracle.length >= FIRST_WINDOW + FINAL_WINDOW && maxBallGapMs <= 3000;
    const loadStatus = !attendancePassed || (latencySummary.maxMs ?? Infinity) >= 1000 ? "fail"
      : timingInconclusive ? "inconclusive" : "pass";
    const status = loadStatus === "pass" && reconnectPassed ? "pass" : loadStatus === "inconclusive" && reconnectPassed
      ? "inconclusive" : "fail";
    const upstreams = [...new Set(clients.flatMap(client => client.upstreams))].map(upstream => ({
      origin: upstream, initialClients: clients.filter(client => client.upstreams[0] === upstream).length,
      finalClients: clients.filter(client => client.upstreams.at(-1) === upstream).length,
    }));
    const changedUpstreams = reconnects.filter(row => {
      const client = clients[row.clientId - 1];
      return client && client.upstreams[0] !== client.upstreams.at(-1);
    }).length;
    const wsInstanceIds = clients.flatMap(client => client.backendInstances).filter((id): id is string => Boolean(id));
    const instanceHeaderExposed = httpInstances.size > 0 || wsInstanceIds.length > 0;
    const allClientsHaveInstance = clients.every(
      client => Boolean(client.backendInstances[0]) && Boolean(client.backendInstances.at(-1)),
    );
    const backendInstances = [...new Set(wsInstanceIds)].map(id => ({
      id,
      initialClients: clients.filter(client => client.backendInstances[0] === id).length,
      finalClients: clients.filter(client => client.backendInstances.at(-1) === id).length,
    }));
    const changedBackendInstances = reconnects.filter(row => {
      const client = clients[row.clientId - 1];
      return Boolean(
        client && client.backendInstances[0] && client.backendInstances.at(-1)
        && client.backendInstances[0] !== client.backendInstances.at(-1),
      );
    }).length;
    let scaled = true;
    let scaleMode: "not_requested" | "backend_identity" | "origin_only" | "failed" = "not_requested";
    let scaleReason = "";
    if (scalePeer) {
      if (instanceHeaderExposed) {
        const distinctIdsOk = allClientsHaveInstance
          && backendInstances.length === 2
          && backendInstances.every(item => item.initialClients === CLIENT_COUNT / 2)
          && changedBackendInstances === DROP_COUNT
          && upstreams.length === 2
          && changedUpstreams === DROP_COUNT;
        if (distinctIdsOk) {
          scaled = true;
          scaleMode = "backend_identity";
        } else {
          scaled = false;
          scaleMode = "failed";
          if (!allClientsHaveInstance || backendInstances.length === 0) {
            scaleReason = "One or more WebSocket handshakes lacked X-Krikbuzz-Instance backend identity";
          } else if (backendInstances.length !== 2) {
            scaleReason = `Expected 2 distinct WebSocket X-Krikbuzz-Instance backends, observed ${backendInstances.length}`;
          } else if (!backendInstances.every(item => item.initialClients === CLIENT_COUNT / 2)) {
            scaleReason = "Initial 50 clients were not split 25/25 across two distinct backend instances";
          } else if (changedBackendInstances !== DROP_COUNT) {
            scaleReason = `Expected ${DROP_COUNT} cross-instance backend switches on reconnect, observed ${changedBackendInstances}`;
          } else {
            scaleReason = "Load test lacks two distinct origins and 10 cross-origin reconnects";
          }
        }
      } else {
        scaled = false;
        scaleMode = "origin_only";
        scaleReason = "Origin-only evidence: X-Krikbuzz-Instance header was absent, so multi-instance backend identity is unverified";
      }
    }
    const scaleStatus = !scalePeer ? "not_applicable" : scaled ? "pass" : "fail";
    const finalStatus = scaled ? status : "fail";
    report = { ...report, status: finalStatus,
      deliveryStatus: status, scaleStatus, scaleMode, scaleReason,
      gates: { "LOAD-1": scaled ? loadStatus : "fail", "LOAD-2": scaled && reconnectPassed ? "pass" : "fail" },
      start, firstEnd, finalStart, end, latencySummary, reconnects,
      upstreams, changedUpstreams, instanceHeaderExposed, backendInstances, changedBackendInstances,
      clients: clients.map(client => ({
        id: client.id, failures: client.failures, upstreams: client.upstreams, backendInstances: client.backendInstances,
      })) };
    await writeFile(join(outputDir, "samples.csv"), csv(liveSamples), "utf8");
    const scaleNote = scalePeer ? `; scale=${scaleStatus} (${scaleMode}${scaleReason ? `: ${scaleReason}` : ""})` : "";
    console.log(`50-client test: ${finalStatus}, ${liveSamples.length}/${expectedPairs.length} live samples; max ${latencySummary.maxMs}ms; p99 ${latencySummary.p99Ms}ms; ${reconnects.length}/10 reconnects${scaleNote}`);
    if (status !== "pass" || !scaled) process.exitCode = status === "inconclusive" && scaled ? 3 : 1;
  } catch (error) {
    report.reason = error instanceof Error ? error.message : "Realtime test failed";
    console.error("Realtime test failed:", report.reason);
    process.exitCode = 1;
  } finally {
    for (const client of clients) client.terminate();
    await Promise.all([
      writeFile(join(outputDir, "report.json"), JSON.stringify({ ...report, finishedAt: new Date().toISOString() }, null, 2), "utf8"),
      writeFile(join(outputDir, "reconnects.json"), JSON.stringify(reconnects, null, 2), "utf8"),
      writeFile(join(outputDir, "expected-pairs.json"), JSON.stringify(expectedPairs), "utf8"),
      writeFile(join(outputDir, "history.json"), JSON.stringify(durableHistory), "utf8"),
    ]);
  }
}

async function main(): Promise<void> {
  let localListener: { close(): Promise<void> } | undefined;
  try {
    if (process.env.VERIFY_START_LOCAL === "1") {
      if (scalePeer) throw new Error("Supply two running upstreams for scale verification");
      const { startListener } = await import("../contract/harness.js");
      const listener = await startListener(true);
      origin = new URL(listener.origin);
      localListener = listener;
    }
    if (process.env.VERIFY_CADENCE_ONLY === "1") await runCadence();
    else await run();
  } finally {
    await localListener?.close();
  }
}

void main().catch(() => { console.error("Realtime suite startup failed"); process.exitCode = 1; });
