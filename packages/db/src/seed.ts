import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { config } from "dotenv";
import { argon2id, hash } from "argon2";
import type { Pool } from "pg";
import { loadConfig } from "../../../infra/config.js";
import { createPool, withTransaction } from "./connection.js";

const roster: Record<string, readonly string[]> = {
  India: [
    "Rohit Sharma", "Shubman Gill", "Virat Kohli", "Suryakumar Yadav", "Rishabh Pant",
    "Hardik Pandya", "Ravindra Jadeja", "Axar Patel", "Kuldeep Yadav", "Jasprit Bumrah",
    "Mohammed Siraj",
  ],
  Australia: [
    "Travis Head", "David Warner", "Mitchell Marsh", "Steve Smith", "Glenn Maxwell",
    "Marcus Stoinis", "Matthew Wade", "Pat Cummins", "Mitchell Starc", "Adam Zampa",
    "Josh Hazlewood",
  ],
};

export interface SeedOptions {
  adminEmail: string;
  adminPassword: string;
}

export async function seed(
  pool: Pool,
  options: SeedOptions,
  hashPassword: (password: string) => Promise<string> = (password) => hash(password, {
    type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1,
  }),
): Promise<void> {
  const email = options.adminEmail.trim().toLowerCase();
  if (!email || !options.adminPassword) throw new Error("Administrator credentials are required.");
  const existing = await pool.query<{ role: string }>("SELECT role FROM users WHERE email = $1", [email]);
  if (existing.rows[0]?.role === "fan") throw new Error("Administrator email already belongs to a fan.");
  const passwordHash = existing.rowCount === 0 ? await hashPassword(options.adminPassword) : null;
  await withTransaction(pool, async (client) => {
    if (passwordHash !== null) {
      await client.query(
        "INSERT INTO users(email, password_hash, name, role) VALUES ($1, $2, 'Demo administrator', 'admin') ON CONFLICT (email) DO NOTHING",
        [email, passwordHash],
      );
    }
    const administrator = await client.query<{ role: string }>("SELECT role FROM users WHERE email = $1 FOR UPDATE", [email]);
    if (administrator.rows[0]?.role !== "admin") throw new Error("Administrator email already belongs to a fan.");
    await client.query(
      `INSERT INTO matches (id, title, team_a, team_b, next_prediction)
       VALUES ('demo', 'India vs Australia', 'India', 'Australia', $1)
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify({ matchCycle: 1, innings: 1, over: 1 })],
    );
    for (const [team, names] of Object.entries(roster)) {
      for (const [index, name] of names.entries()) {
        await client.query(
          `INSERT INTO rosters(match_id, version, team, position, player_name, can_bowl)
           VALUES ('demo', 1, $1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [team, index + 1, name, index >= 5],
        );
      }
    }
  });
}

async function main(): Promise<void> {
  config();
  const settings = loadConfig(process.env, { requireAdmin: true });
  if (!settings.adminEmail || !settings.adminPassword) throw new Error("Administrator credentials are required.");
  const pool = createPool(settings.databaseUrl);
  try {
    await seed(pool, { adminEmail: settings.adminEmail, adminPassword: settings.adminPassword });
    console.log("Database seed completed.");
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error("Database seed failed. Check credentials, collisions and the schema.");
    process.exitCode = 1;
  });
}
