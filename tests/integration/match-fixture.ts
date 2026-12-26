import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type { User } from '@krikbuzz/contracts';
import { createPool, migrate, withTransaction, type Pool } from '@krikbuzz/db';

export function isolatedDatabase(): string {
  const url = process.env.TEST_DATABASE_URL;
  const isTest = (value: string) => /(?:^|[_-])test(?:$|[_-])/.test(decodeURIComponent(new URL(value).pathname.slice(1)));
  if (!url || !isTest(url)) throw new Error('An isolated TEST_DATABASE_URL is required');
  return url;
}

export async function withMatchFixture(
  run: (pool: Pool, matchId: string, addFan: () => Promise<User>) => Promise<void>,
) {
  const pool = createPool(isolatedDatabase());
  const matchId = `fixture-match-${randomUUID()}`;
  const users: string[] = [];
  let created = false;
  try {
    await migrate(pool);
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO matches(id,title,team_a,team_b,overs_limit,status,next_prediction)
         VALUES($1,'Isolated match','India','Australia',2,'completed','{"matchCycle":1,"innings":1,"over":1}')`, [matchId],
      );
      await client.query(
        `INSERT INTO rosters(match_id,version,team,position,player_name,can_bowl)
         SELECT $1,1,team,position,team || ' ' || position,true
         FROM unnest(ARRAY['India','Australia']::text[]) AS team CROSS JOIN generate_series(1,11) AS position`, [matchId],
      );
    });
    created = true;
    const addFan = async () => {
      const email = `fan-${randomUUID()}@example.test`;
      const { rows } = await pool.query<User>(
        "INSERT INTO users(email,name,password_hash) VALUES($1,'Fixture fan','fixture-only') RETURNING id,email,name,role", [email],
      );
      users.push(rows[0].id);
      return rows[0];
    };
    await run(pool, matchId, addFan);
  } finally {
    try {
      if (created) {
        await withTransaction(pool, async (client) => {
          await client.query('DELETE FROM jobs WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM outbox WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM innings_summaries WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM chat_messages WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM predictions WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM push_subscriptions WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM balls WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM rosters WHERE match_id=$1', [matchId]);
          await client.query('DELETE FROM matches WHERE id=$1', [matchId]);
          await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
        });
      }
    } finally { await pool.end(); }
  }
}
