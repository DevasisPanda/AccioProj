import {
  InningsScorecardResponseSchema, MatchSchema,
  type Innings, type InningsScorecardResponse, type Match,
} from "@krikbuzz/contracts";

export type ScorecardsMap = Partial<Record<Innings, InningsScorecardResponse>>;
type Saved = { version: 1; match: Match; scorecards?: ScorecardsMap; savedAt: number };

const DEBOUNCE_MS = 400;
const MAX_WAIT_MS = 2000;

function sanitizeScorecards(raw: unknown, match: Match): ScorecardsMap {
  if (!raw || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const result: ScorecardsMap = {};
  for (const innings of [1, 2] as const) {
    const entry = record[String(innings)];
    if (entry === undefined) continue;
    const parsed = InningsScorecardResponseSchema.safeParse(entry);
    if (
      parsed.success
      && parsed.data.matchId === match.id
      && parsed.data.matchCycle === match.matchCycle
      && parsed.data.innings === innings
    ) {
      result[innings] = parsed.data;
    }
  }
  return result;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const connection = indexedDB.open("krikbuzz-public-score", 1);
    connection.onupgradeneeded = () => connection.result.createObjectStore("snapshots");
    connection.onerror = () => reject(connection.error);
    connection.onsuccess = () => resolve(connection.result);
  });
}

export async function readSaved(matchId: string): Promise<Saved | null> {
  try {
    const db = await open();
    return await new Promise((resolve) => {
      const get = db.transaction("snapshots").objectStore("snapshots").get(matchId);
      get.onsuccess = () => {
        const stored = get.result as Saved | undefined;
        const match = MatchSchema.safeParse(stored?.match);
        if (stored?.version === 1 && match.success && Number.isFinite(stored.savedAt)) {
          const scorecards = sanitizeScorecards(stored.scorecards, match.data);
          resolve({ version: 1, match: match.data, scorecards, savedAt: stored.savedAt });
        } else {
          resolve(null);
        }
        db.close();
      };
      get.onerror = () => { resolve(null); db.close(); };
    });
  } catch { return null; }
}

let lastWrite: Promise<void> = Promise.resolve();
let pending = new Map<string, Saved>();
let debounceTimer = 0;
let firstPendingAt = 0;
let writtenOnce = new Set<string>();
let lifecycleBound = false;

function writeSnapshots(entries: Saved[]): void {
  if (!entries.length) return;
  lastWrite = lastWrite.catch(() => undefined).then(async () => {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("snapshots", "readwrite");
      const store = transaction.objectStore("snapshots");
      for (const value of entries) store.put(value, value.match.id);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => { db.close(); reject(transaction.error); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    });
  }).catch(() => undefined);
}

export function flushPublic(): void {
  if (debounceTimer) {
    window.clearTimeout(debounceTimer);
    debounceTimer = 0;
  }
  firstPendingAt = 0;
  if (!pending.size) return;
  const batch = [...pending.values()];
  pending = new Map();
  for (const item of batch) writtenOnce.add(item.match.id);
  writeSnapshots(batch);
}

function bindLifecycle(): void {
  if (lifecycleBound || typeof window === "undefined") return;
  lifecycleBound = true;
  const flush = () => flushPublic();
  const onVisibility = () => { if (document.hidden) flushPublic(); };
  window.addEventListener("pagehide", flush);
  window.addEventListener("beforeunload", flush);
  document.addEventListener("visibilitychange", onVisibility);
}

export function savePublic(match: Match, freshness: number, scorecards?: ScorecardsMap): void {
  bindLifecycle();
  const value: Saved = {
    version: 1,
    match,
    ...(scorecards ? { scorecards: sanitizeScorecards(scorecards, match) } : {}),
    savedAt: freshness,
  };
  pending.set(match.id, value);
  // Persist the very first snapshot immediately so cold offline reloads always have a baseline.
  if (!writtenOnce.has(match.id)) {
    flushPublic();
    return;
  }
  const now = performance.now();
  if (!firstPendingAt) firstPendingAt = now;
  const elapsed = now - firstPendingAt;
  if (elapsed >= MAX_WAIT_MS) {
    flushPublic();
    return;
  }
  if (debounceTimer) window.clearTimeout(debounceTimer);
  const wait = Math.min(DEBOUNCE_MS, Math.max(0, MAX_WAIT_MS - elapsed));
  debounceTimer = window.setTimeout(() => {
    debounceTimer = 0;
    flushPublic();
  }, wait);
}
