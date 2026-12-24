import { MatchSchema, type Match } from "@krikbuzz/contracts";

type Saved = { version: 1; match: Match; savedAt: number };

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
        resolve(stored?.version === 1 && match.success && Number.isFinite(stored.savedAt)
          ? { ...stored, match: match.data } : null);
        db.close();
      };
      get.onerror = () => { resolve(null); db.close(); };
    });
  } catch { return null; }
}

let lastWrite: Promise<void> = Promise.resolve();
export function savePublic(match: Match, freshness: number): void {
  const value: Saved = { version: 1, match, savedAt: freshness };
  lastWrite = lastWrite.catch(() => undefined).then(async () => {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("snapshots", "readwrite");
      transaction.objectStore("snapshots").put(value, match.id);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => { db.close(); reject(transaction.error); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    });
  }).catch(() => undefined);
}
