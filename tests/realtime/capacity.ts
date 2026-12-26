import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import WebSocket from "ws";

const ALLOWED_STAGES = new Set([100, 250, 500, 1000]);
const CONNECT_BATCH_SIZE = 50;
const SAMPLE_INTERVAL_MS = 2_000;
const MAX_SAFE_LATENCY_MS = 5_000;
const MAX_SAFE_ERROR_RATE = 0.01;
const MATCH = "demo";

interface Ball {
  seq: number;
  matchId: string;
  serverTimestamp: number;
}

interface CapacityClientState {
  id: number;
  socket?: WebSocket;
  synced: boolean;
  cursor: number;
  failed: boolean;
  seenLiveSeqs: Set<number>;
  duplicates: number;
  outOfOrder: number;
  receivedBytes: number;
  latenciesMs: number[];
}

interface ResourceSample {
  elapsedMs: number;
  rssMb: number;
  cpuUserMs: number;
  cpuSystemMs: number;
  eventLoopLagP99Ms: number;
  eventLoopLagMaxMs: number;
  connectedClients: number;
  errorRate: number;
}

function parseWindowMs(input: string): number {
  const match = /^(\d+)s?$/.exec(input.trim());
  assert(match, "Use --window as positive seconds such as 20s");
  const seconds = Number(match[1]);
  assert(Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 300,
    "Window must be between 1s and 300s");
  return seconds * 1_000;
}

function parseLoopbackUrl(input: string): URL {
  const url = new URL(input);
  assert(["http:", "https:"].includes(url.protocol) && !url.username && !url.password
    && url.pathname === "/" && !url.search && !url.hash,
  "Use a plain HTTP(S) origin for --url");
  assert(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
    "Capacity harness only targets loopback origins");
  return url;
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
  const row = object(value);
  assert.equal(row.matchId, MATCH, "Wrong match room");
  assert(typeof row.serverTimestamp === "number" && Number.isSafeInteger(row.serverTimestamp),
    "Missing server timestamp");
  return { seq: seqOf(row.seq), matchId: MATCH, serverTimestamp: row.serverTimestamp };
}

function nearestRank(sorted: number[], fraction: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!;
}

async function fetchJson(origin: URL, path: string): Promise<unknown> {
  const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200, `GET ${path} status`);
  return response.json();
}

async function fetchHead(origin: URL): Promise<number> {
  const matches = await fetchJson(origin, "/api/matches");
  assert(Array.isArray(matches), "Expected match list");
  const demo = matches.map(object).find(match => match.id === MATCH);
  assert(demo && demo.status === "live", "The live demo match must be present");
  return seqOf(demo.latestSeq);
}

async function fetchHistory(origin: URL, since: number, through: number): Promise<Ball[]> {
  if (through <= since) return [];
  const payload = object(await fetchJson(origin, `/api/matches/${MATCH}/balls?since=${since}`));
  assert(Array.isArray(payload.balls), "Expected ball history");
  return payload.balls.map(readBall).filter(ball => ball.seq <= through);
}

function rawByteLength(data: WebSocket.RawData): number {
  if (Buffer.isBuffer(data)) return data.byteLength;
  if (Array.isArray(data)) return data.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  return data.byteLength;
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    options: {
      clients: { type: "string", default: "100" },
      window: { type: "string", default: "20s" },
      url: { type: "string", default: "http://127.0.0.1:8080" },
      out: { type: "string" },
    },
    strict: true,
  });
  const clientCount = Number(values.clients);
  assert(ALLOWED_STAGES.has(clientCount), "Clients must be one of 100, 250, 500, or 1000");
  const windowMs = parseWindowMs(values.window);
  const origin = parseLoopbackUrl(values.url);
  const startedAt = new Date().toISOString();
  const outPath = values.out ?? join(
    "artifacts",
    "capacity",
    `capacity-${clientCount}-${startedAt.replace(/[:.]/g, "-")}.json`,
  );

  const states: CapacityClientState[] = Array.from({ length: clientCount }, (_, index) => ({
    id: index + 1,
    synced: false,
    cursor: 0,
    failed: false,
    seenLiveSeqs: new Set<number>(),
    duplicates: 0,
    outOfOrder: 0,
    receivedBytes: 0,
    latenciesMs: [],
  }));
  const resourceSamples: ResourceSample[] = [];
  const eventLoop = monitorEventLoopDelay({ resolution: 20 });
  const cpuBaseline = process.cpuUsage();
  const startWall = performance.now();
  let stoppedEarly = false;
  let stopReason = "";
  let measureStartSeq = 0;
  let measureEndSeq = 0;
  let peakRssMb = process.memoryUsage().rss / (1024 * 1024);
  let measuring = false;
  let shuttingDown = false;
  let triggerStop: (reason: string) => void = () => {};
  const stopPromise = new Promise<void>(resolve => {
    triggerStop = (reason: string) => {
      if (!stoppedEarly && !shuttingDown) {
        stoppedEarly = true;
        stopReason = reason;
      }
      resolve();
    };
  });

  const markFailed = (state: CapacityClientState): void => {
    if (state.failed) return;
    state.failed = true;
    const errorCount = states.reduce((sum, item) => sum + Number(item.failed), 0);
    if (errorCount / clientCount > MAX_SAFE_ERROR_RATE) {
      triggerStop(`Error rate exceeded ${MAX_SAFE_ERROR_RATE * 100}% (${errorCount}/${clientCount})`);
    }
  };

  const closeAll = (): void => {
    shuttingDown = true;
    for (const state of states) {
      state.socket?.terminate();
    }
  };

  const handleSignal = (): void => triggerStop("Interrupted by signal");
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);
  eventLoop.enable();

  const sampler = setInterval(() => {
    const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
    peakRssMb = Math.max(peakRssMb, rssMb);
    const cpu = process.cpuUsage(cpuBaseline);
    const errorCount = states.reduce((sum, item) => sum + Number(item.failed), 0);
    resourceSamples.push({
      elapsedMs: Math.round(performance.now() - startWall),
      rssMb,
      cpuUserMs: Math.round(cpu.user / 1_000),
      cpuSystemMs: Math.round(cpu.system / 1_000),
      eventLoopLagP99Ms: Number((eventLoop.percentile(99) / 1_000_000).toFixed(2)),
      eventLoopLagMaxMs: Number((eventLoop.max / 1_000_000).toFixed(2)),
      connectedClients: states.filter(item => item.socket?.readyState === WebSocket.OPEN).length,
      errorRate: Number((errorCount / clientCount).toFixed(4)),
    });
  }, SAMPLE_INTERVAL_MS);

  try {
    assert.deepEqual(await fetchJson(origin, "/api/health"), { status: "ok" });
    const initialHead = await fetchHead(origin);
    const connectClient = (state: CapacityClientState): Promise<void> => new Promise(resolve => {
      state.cursor = initialHead;
      const wsUrl = new URL("/ws", origin);
      wsUrl.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
      wsUrl.searchParams.set("matchId", MATCH);
      wsUrl.searchParams.set("since", String(initialHead));
      const socket = new WebSocket(wsUrl);
      state.socket = socket;
      const timer = setTimeout(() => {
        markFailed(state);
        socket.terminate();
        resolve();
      }, 15_000);
      socket.on("message", (raw) => {
        const receivedAtMs = Date.now();
        state.receivedBytes += rawByteLength(raw);
        try {
          const event = object(JSON.parse(raw.toString()));
          if (event.matchId !== MATCH) throw new Error("Mismatched room");
          if (event.type === "ball") {
            const ball = readBall(event.ball);
            const seq = seqOf(event.seq);
            if (seq !== ball.seq) throw new Error("Cursor mismatch");
            if (measuring && seq > measureStartSeq && (measureEndSeq === 0 || seq <= measureEndSeq)) {
              const latencyMs = receivedAtMs - ball.serverTimestamp;
              state.latenciesMs.push(latencyMs);
              if (state.seenLiveSeqs.has(seq)) state.duplicates++;
              else state.seenLiveSeqs.add(seq);
              if (seq <= state.cursor) state.outOfOrder++;
              if (latencyMs >= MAX_SAFE_LATENCY_MS) {
                triggerStop(`Max live latency reached ${latencyMs}ms (limit ${MAX_SAFE_LATENCY_MS}ms)`);
              }
            }
            state.cursor = Math.max(state.cursor, seq);
          } else if (event.type === "synced" && !state.synced) {
            state.synced = true;
            clearTimeout(timer);
            resolve();
          }
        } catch {
          // Never log raw socket frames.
          markFailed(state);
          if (!state.synced) {
            clearTimeout(timer);
            socket.terminate();
            resolve();
          }
        }
      });
      socket.on("error", () => {
        markFailed(state);
        clearTimeout(timer);
        resolve();
      });
      socket.on("close", () => {
        clearTimeout(timer);
        if (!shuttingDown) markFailed(state);
        resolve();
      });
    });

    for (let offset = 0; offset < states.length && !stoppedEarly; offset += CONNECT_BATCH_SIZE) {
      await Promise.all(states.slice(offset, offset + CONNECT_BATCH_SIZE).map(connectClient));
    }

    if (!stoppedEarly) {
      measureStartSeq = await fetchHead(origin);
      measuring = true;
      let windowTimer: NodeJS.Timeout | undefined;
      await Promise.race([
        new Promise<void>(resolve => { windowTimer = setTimeout(resolve, windowMs); }),
        stopPromise,
      ]);
      if (windowTimer) clearTimeout(windowTimer);
      if (!stoppedEarly) {
        measureEndSeq = await fetchHead(origin);
        let graceTimer: NodeJS.Timeout | undefined;
        await Promise.race([
          new Promise<void>(resolve => { graceTimer = setTimeout(resolve, 1_200); }),
          stopPromise,
        ]);
        if (graceTimer) clearTimeout(graceTimer);
      }
      measuring = false;
    }
  } finally {
    clearInterval(sampler);
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    closeAll();
    eventLoop.disable();
  }

  const history = stoppedEarly ? [] : await fetchHistory(origin, measureStartSeq, measureEndSeq);
  const expectedSeqs = new Set(history.map(ball => ball.seq));
  let missingPairs = 0;
  let duplicatePairs = 0;
  let outOfOrder = 0;
  let observedPairs = 0;
  let totalFrameBytes = 0;
  const allLatencies: number[] = [];

  for (const state of states) {
    totalFrameBytes += state.receivedBytes;
    duplicatePairs += state.duplicates;
    outOfOrder += state.outOfOrder;
    for (const seq of expectedSeqs) {
      if (state.seenLiveSeqs.has(seq)) observedPairs++;
      else missingPairs++;
    }
    allLatencies.push(...state.latenciesMs);
  }
  allLatencies.sort((a, b) => a - b);

  const syncedClients = states.filter(state => state.synced).length;
  const errorCount = states.reduce((sum, state) => sum + Number(state.failed), 0);
  const errorRate = Number((errorCount / clientCount).toFixed(4));
  const cpuTotal = process.cpuUsage(cpuBaseline);
  const elapsedSec = Math.max(0.001, (performance.now() - startWall) / 1_000);
  const expectedPairs = expectedSeqs.size * clientCount;
  const status = stoppedEarly ? "stopped"
    : errorRate > MAX_SAFE_ERROR_RATE || missingPairs > 0 || duplicatePairs > 0 || outOfOrder > 0
      || (allLatencies.at(-1) ?? Infinity) >= MAX_SAFE_LATENCY_MS
      ? "fail"
      : "pass";

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    target: origin.origin,
    stageClients: clientCount,
    windowMs,
    status,
    stoppedEarly,
    stopReason: stopReason || null,
    measureStartSeq,
    measureEndSeq,
    syncedClients,
    errorCount,
    errorRate,
    expectedPairs,
    observedPairs,
    missingPairs,
    duplicatePairs,
    outOfOrder,
    latencyMs: {
      min: allLatencies[0] ?? null,
      median: nearestRank(allLatencies, 0.5),
      p95: nearestRank(allLatencies, 0.95),
      p99: nearestRank(allLatencies, 0.99),
      max: allLatencies.at(-1) ?? null,
    },
    frameBytes: {
      note: "Received payload bytes across clients represent estimated server outbound WebSocket frame payload bytes.",
      total: totalFrameBytes,
      bytesPerClientPerSec: Math.round(totalFrameBytes / clientCount / elapsedSec),
    },
    clientHarnessResources: {
      note: "Measured on the local capacity harness process.",
      peakRssMb: Number(peakRssMb.toFixed(2)),
      cpuUserMs: Math.round(cpuTotal.user / 1_000),
      cpuSystemMs: Math.round(cpuTotal.system / 1_000),
      eventLoopLagP99Ms: Number((eventLoop.percentile(99) / 1_000_000).toFixed(2)),
      eventLoopLagMaxMs: Number((eventLoop.max / 1_000_000).toFixed(2)),
    },
    resourceSamples,
  };

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(
    `Capacity ${clientCount} clients (${values.window}): ${status}`
    + ` | synced ${syncedClients}/${clientCount}`
    + ` | errors ${errorCount} (${(errorRate * 100).toFixed(2)}%)`
    + ` | missing ${missingPairs} dup ${duplicatePairs} ooo ${outOfOrder}`
    + ` | p99 ${report.latencyMs.p99 ?? "n/a"}ms max ${report.latencyMs.max ?? "n/a"}ms`
    + ` | report ${outPath}`,
  );
  if (stopReason) console.error("Safety stop:", stopReason);
  if (status !== "pass") process.exitCode = 1;
}

void run().catch((error: unknown) => {
  console.error("Capacity test failed:", error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
