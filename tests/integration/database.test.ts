import "dotenv/config";
import { randomUUID } from "node:crypto";
import { verify } from "argon2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, lockMatch, migrate, seed, safeSequence, withTransaction, readSnapshot } from "../../packages/db/src/index.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/(?:^|[_-])test(?:$|[_-])/.test(new URL(url).pathname.slice(1))) {
  throw new Error("An isolated TEST_DATABASE_URL is required for the database integration suite.");
}
const pool = createPool(url);
const matchId = `fixture-db-${randomUUID()}`;
const email = `fan-${randomUUID()}@example.test`;
let fanId: string;
const ballSql = `
  INSERT INTO balls(match_id, seq, match_cycle, innings, over_number, ball_in_over, is_legal,
    striker_name, non_striker_name, bowler_name, runs_off_bat, extras_runs, extras_type,
    total_runs, is_wicket, score_after)
  VALUES ($1, $2, 1, 1, 1, 0, false, 'A', 'B', 'Z', 0, 1, 'wide', 1, false, $3)
`;

beforeAll(async () => {
  await migrate(pool);
  await migrate(pool);
  await pool.query("INSERT INTO matches(id, title, team_a, team_b) VALUES ($1, 'Database fixture', 'X', 'Y')", [matchId]);
  const result = await pool.query<{ id: string }>(
    "INSERT INTO users(email, name, password_hash) VALUES ($1,'Synthetic fan','fixture-only') RETURNING id",
    [email],
  );
  fanId = result.rows[0].id;
});

afterAll(async () => {
  try {
    await pool.query("DELETE FROM outbox WHERE match_id = $1", [matchId]);
    await pool.query("DELETE FROM predictions WHERE match_id = $1", [matchId]);
    await pool.query("DELETE FROM balls WHERE match_id = $1", [matchId]);
    await pool.query("DELETE FROM matches WHERE id = $1", [matchId]);
    await pool.query("DELETE FROM users WHERE email = $1", [email]);
  } finally { await pool.end(); }
});

describe("DB-1 real PostgreSQL", () => {
  it("rolls back sequence, delivery and outbox atomically", async () => {
    await expect(withTransaction(pool, async (client) => {
      expect(safeSequence((await lockMatch(client, matchId))!.last_seq)).toBe(0);
      await client.query("UPDATE matches SET last_seq = 1 WHERE id = $1", [matchId]);
      await client.query(ballSql, [matchId, 1, JSON.stringify({ runs: 1, legalBalls: 0 })]);
      await client.query("INSERT INTO outbox(event_key, match_id, kind, related_seq, payload) VALUES ($1,$2,'ball',1,'{}')",
        [`ball/${matchId}/1`, matchId]);
      throw new Error("forced rollback");
    })).rejects.toThrow("forced rollback");
    await readSnapshot(pool, async (client) => {
      const head = await client.query<{ last_seq: string }>("SELECT last_seq FROM matches WHERE id=$1", [matchId]);
      expect(head.rows[0].last_seq).toBe("0");
      expect((await client.query("SELECT id FROM balls WHERE match_id=$1", [matchId])).rowCount).toBe(0);
      expect((await client.query("SELECT id FROM outbox WHERE match_id=$1", [matchId])).rowCount).toBe(0);
    });
    await withTransaction(pool, async (client) => {
      await lockMatch(client, matchId);
      await client.query(ballSql, [matchId, 1, JSON.stringify({ runs: 1, legalBalls: 0 })]);
      await client.query("UPDATE matches SET last_seq = 1 WHERE id=$1", [matchId]);
    });
    await expect(pool.query(ballSql, [matchId, 1, "{}"])).rejects.toMatchObject({ code: "23505" });
  });

  it("enforces canonical predictions by cycle and bucket", async () => {
    const insert = "INSERT INTO predictions(match_id, user_id, match_cycle, innings, over_number, bucket) VALUES ($1,$2,$3,1,2,$4)";
    await pool.query(insert, [matchId, fanId, 1, "0-5"]);
    await expect(pool.query(insert, [matchId, fanId, 1, "11+"])).rejects.toMatchObject({ code: "23505" });
    await pool.query(insert, [matchId, fanId, 2, "11+"]);
    await expect(pool.query(insert, [matchId, fanId, 3, "wrong"])).rejects.toMatchObject({ code: "23514" });
    await expect(pool.query("UPDATE predictions SET status='scored' WHERE match_id=$1", [matchId]))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("keeps a second seed idempotent and preserves the original admin hash", async () => {
    const demoEmail = `admin-${randomUUID()}@example.test`;
    const password = `synthetic-${randomUUID()}`;
    try {
      await seed(pool, { adminEmail: demoEmail, adminPassword: password });
      const query = "SELECT id, role, password_hash FROM users WHERE email = $1";
      const first = await pool.query<{ id: string; role: string; password_hash: string }>(query, [demoEmail]);
      await seed(pool, { adminEmail: demoEmail, adminPassword: "another-synthetic-password" });
      const second = await pool.query(query, [demoEmail]);
      expect(second.rows).toEqual(first.rows);
      expect(first.rows[0].role).toBe("admin");
      expect(await verify(first.rows[0].password_hash, password)).toBe(true);
      const teams = await pool.query<{ team: string; players: number }>(
        "SELECT team, count(*)::integer AS players FROM rosters WHERE match_id='demo' GROUP BY team ORDER BY team",
      );
      expect(teams.rows).toEqual([{ team: "Australia", players: 11 }, { team: "India", players: 11 }]);
      await expect(seed(pool, { adminEmail: email, adminPassword: password })).rejects.toThrow(/fan/);
    } finally {
      await pool.query("DELETE FROM users WHERE email=$1", [demoEmail]);
    }
  });
});
