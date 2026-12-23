import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { config } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate as runMigrations } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import { createPool } from "./connection.js";

export async function migrate(pool: Pool): Promise<void> {
  // Serialize migrations across competing startup processes.
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(80612431)");
    await runMigrations(drizzle(client), {
      migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    });
  } finally {
    try { await client.query("SELECT pg_advisory_unlock(80612431)"); } finally { client.release(); }
  }
}

async function main(): Promise<void> {
  config();
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  const pool = createPool(process.env.DATABASE_URL);
  try {
    await migrate(pool);
    console.log("Database migrations completed.");
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error("Database migration failed.");
    process.exitCode = 1;
  });
}
