import pg, { type QueryResultRow } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";
const { Pool } = pg;
export type { Pool, PoolClient, QueryResultRow } from "pg";

export function createPool(connectionString: string): pg.Pool {
  const pool = new Pool({
    connectionString, max: 12, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000, statement_timeout: 15000,
  });
  // An idle socket failure must not crash the process.
  pool.on("error", () => console.warn("PostgreSQL idle connection interrupted."));
  return pool;
}

export function createDb(pool: pg.Pool) {
  return drizzle(pool, { schema });
}

export async function withTransaction<T>(
  pool: pg.Pool,
  operation: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* transaction connection already lost */ }
    throw error;
  } finally {
    client.release();
  }
}

export async function readSnapshot<T>(
  pool: pg.Pool,
  operation: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(pool, async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return operation(client);
  });
}

export interface MatchRow extends QueryResultRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: "live" | "innings_break" | "completed";
  current_innings: 1 | 2;
  overs_limit: number;
  match_cycle: number;
  last_seq: string;
  next_delivery_at: Date;
  score_state: unknown;
  next_prediction: unknown;
  roster_version: number;
  created_at: Date;
}

export async function lockMatch(client: pg.PoolClient, id: string): Promise<MatchRow | null> {
  const result = await client.query<MatchRow>("SELECT * FROM matches WHERE id = $1 FOR UPDATE", [id]);
  return result.rows[0] ?? null;
}

export function safeSequence(value: string | number | bigint): number {
  if ((typeof value === "string" && !/^\d+$/.test(value))
    || (typeof value === "number" && !Number.isSafeInteger(value))) {
    throw new RangeError("Invalid stored sequence.");
  }
  const sequence = Number(value);
  if (!Number.isSafeInteger(sequence) || sequence < 0) {
    throw new RangeError("Invalid stored sequence.");
  }
  return sequence;
}
