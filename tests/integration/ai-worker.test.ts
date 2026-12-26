import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPool, migrate, withTransaction } from '@krikbuzz/db';
import { generateDelivery, applyDelivery, initialState, type MatchContext, type MatchState } from '@krikbuzz/cricket';
import type { BallEvent, Ball, Summary } from '@krikbuzz/contracts';
import { loadConfig } from '../../infra/config.js';
import { startWorker } from '../../apps/worker/src/worker.js';
import { appendBall } from '../../apps/server/src/matches/append.js';
import { ask } from '@krikbuzz/ai';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|[_-])test(?:$|[_-])/.test(new URL(database).pathname.slice(1))) {
  throw new Error('An isolated TEST_DATABASE_URL is required for AI worker integration');
}
const pool = createPool(database);
const matchId = `fixture-ai-${randomUUID()}`;
const config = {
  ...loadConfig({ ...process.env, DATABASE_URL: database, TEST_DATABASE_URL: database, NODE_ENV: 'test', LLM_MODE: 'test' }),
  llmMode: 'degraded' as const,
};
const fixture: MatchContext = {
  matchId, teamA: 'India', teamB: 'Australia', oversLimit: 1,
  rosterA: Array.from('ABCDEFGHIJK', (name) => ({ name, canBowl: true })),
  rosterB: Array.from('ZYXWVUTSRQP', (name) => ({ name, canBowl: true })),
};

beforeAll(async () => {
  await migrate(pool);
  await pool.query("INSERT INTO matches(id,title,team_a,team_b,overs_limit,status) VALUES($1,'AI fixture','India','Australia',1,'completed')", [matchId]);
});

afterAll(async () => {
  try {
    for (const table of ['jobs', 'outbox', 'innings_summaries', 'predictions', 'balls', 'rosters', 'matches']) {
      await pool.query(`DELETE FROM ${table} WHERE ${table === 'matches' ? 'id' : 'match_id'}=$1`, [matchId]);
    }
  } finally { await pool.end(); }
});

async function waitUntil(check: () => Promise<boolean>, timeout = 10000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('Timed out waiting for worker completion');
}

async function insertFixtureBall(state: MatchState, rng: () => number, dispatched: boolean): Promise<MatchState> {
  const delivery = generateDelivery(state, rng);
  const transition = applyDelivery(state, delivery);
  const timestamp = Date.now();
  const ball: Ball = { ...delivery, id: randomUUID(), commentary: null, serverTimestamp: timestamp, createdAt: new Date(timestamp).toISOString() };
  const event: BallEvent = { type: 'ball', matchId, seq: ball.seq, ball, scoreboard: transition.scoreboard,
    serverTimestamp: timestamp, nextPrediction: transition.nextPrediction };
  await withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO balls(id,match_id,seq,match_cycle,innings,over_number,ball_in_over,is_legal,striker_name,non_striker_name,
        bowler_name,runs_off_bat,extras_runs,extras_type,total_runs,is_wicket,wicket_type,dismissed_batter,score_after,slot_after,server_timestamp)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [ball.id, matchId, ball.seq, ball.matchCycle, ball.innings, ball.overNumber, ball.ballInOver, ball.isLegal, ball.strikerName,
        ball.nonStrikerName, ball.bowlerName, ball.runsOffBat, ball.extrasRuns, ball.extrasType, ball.totalRuns, ball.isWicket,
        ball.wicketType, ball.dismissedBatter, JSON.stringify(event.scoreboard), event.nextPrediction ? JSON.stringify(event.nextPrediction) : null, timestamp]);
    await client.query(`INSERT INTO outbox(event_key,match_id,kind,related_seq,payload,dispatched_at)
      VALUES($1,$2,'ball',$3,$4,CASE WHEN $5 THEN clock_timestamp() ELSE NULL END)`,
      [`ball/${matchId}/${ball.seq}`, matchId, ball.seq, JSON.stringify(event), dispatched]);
    await client.query('UPDATE matches SET last_seq=$2,match_cycle=$3,current_innings=$4,score_state=$5,next_prediction=$6 WHERE id=$1',
      [matchId, ball.seq, ball.matchCycle, ball.innings, JSON.stringify(transition.state),
        event.nextPrediction ? JSON.stringify(event.nextPrediction) : null]);
  });
  return transition.state;
}

describe('AI-1 and AI-5 durable worker integration', () => {
  it('waits for relay handoff, recovers an expired lease, and persists one original-cycle summary during rollover', async () => {
    let state = initialState(fixture);
    state = await insertFixtureBall(state, () => 0.9, false); // seq 1 wide
    let close = startWorker(pool, config, { matchId });
    try {
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect((await pool.query('SELECT id FROM jobs WHERE match_id=$1', [matchId])).rowCount).toBe(0);
    } finally { await close(); }
    await pool.query('UPDATE outbox SET dispatched_at=clock_timestamp() WHERE match_id=$1 AND related_seq=1', [matchId]);
    await pool.query(`INSERT INTO jobs(job_key,kind,match_id,match_cycle,innings,through_seq,state,lease_owner,lease_until,attempts,available_at)
      VALUES($1,'commentary',$2,1,1,1,'running','expired-worker',clock_timestamp()-interval '1 second',1,clock_timestamp()-interval '1 minute')`,
      [`commentary/${matchId}/1`, matchId]);
    for (let index = 0; index < 6; index += 1) {
      state = await insertFixtureBall(state, () => index < 2 ? 0.81 : 0, true); // two fours then four dots
    }
    expect(state.scoreboard).toMatchObject({ throughSeq: 7, runs: 9, wickets: 0, overs: '1.0', inningsComplete: true });
    state = await insertFixtureBall(state, () => 0.87, true); // chase six
    state = await insertFixtureBall(state, () => 0.81, true); // chase four, wins
    expect(state.scoreboard).toMatchObject({ throughSeq: 9, runs: 10, target: 10, cycleComplete: true });
    state = await insertFixtureBall(state, () => 0, true); // next cycle 2
    expect(state.scoreboard).toMatchObject({ throughSeq: 10, matchCycle: 2, innings: 1 });
    close = startWorker(pool, config, { matchId });
    const closeOther = startWorker(pool, config, { matchId });
    try {
      await waitUntil(async () => Number((await pool.query<{ count: string }>(
        "SELECT count(*) FROM jobs WHERE match_id=$1 AND state='completed'", [matchId])).rows[0]!.count) === 12);
    } finally {
      await Promise.all([close(), closeOther()]);
    }
    expect((await pool.query<{ attempts: number }>("SELECT attempts FROM jobs WHERE match_id=$1 AND through_seq=1 AND kind='commentary'", [matchId])).rows[0]!.attempts).toBe(2);
    expect(Number((await pool.query<{ count: string }>(
      "SELECT count(*) FROM balls WHERE match_id=$1 AND commentary IS NOT NULL AND commentary_source='fallback'", [matchId])).rows[0]!.count)).toBe(10);
    const { rows: summaries } = await pool.query<{ match_cycle: number; innings: number; through_seq: string; summary_text: string; highlights_json: string[] }>(
      'SELECT match_cycle,innings,through_seq,summary_text,highlights_json FROM innings_summaries WHERE match_id=$1 ORDER BY innings', [matchId]);
    expect(summaries).toHaveLength(2);
    expect(summaries[0]).toMatchObject({ match_cycle: 1, innings: 1, through_seq: '7', summary_text: 'India finished on 9/0 after 1.0 overs.' });
    expect(summaries[1]).toMatchObject({ match_cycle: 1, innings: 2, through_seq: '9', summary_text: 'Australia finished on 10/0 after 0.2 overs. Australia won by 10 wickets.' });
    expect(summaries.every((summary) => summary.highlights_json.length === 3)).toBe(true);
    const { rows: events } = await pool.query<{ payload: { summary: Summary } }>("SELECT payload FROM outbox WHERE match_id=$1 AND kind='innings_summary'", [matchId]);
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.payload.summary.matchCycle === 1)).toBe(true);
    expect(await ask(pool, matchId, 'What is the current score?', config)).toContain('0/0 after 0.1 overs');
  }, 20000);

  it('does not delay a committed next ball while a provider is stalled, and falls back at deadline', async () => {
    const slowConfig = { ...config, llmMode: 'real' as const, llmProvider: 'openai' as const,
      llmApiKey: 'synthetic-provider-key', llmModel: 'synthetic-model' };
    const pending = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', pending);
    const first = await appendBall(pool, matchId, 'manual', 2000);
    expect(first?.seq).toBe(11);
    // Controlled handoff fixture isolates worker timing from the shared integration relay.
    await pool.query('UPDATE outbox SET dispatched_at=clock_timestamp() WHERE match_id=$1 AND kind=\'ball\' AND related_seq=11', [matchId]);
    const close = startWorker(pool, slowConfig, { matchId });
    try {
      await waitUntil(async () => pending.mock.calls.length > 0);
      const start = performance.now();
      const next = await appendBall(pool, matchId, 'manual', 2000);
      expect(next?.seq).toBe(12);
      expect(performance.now() - start).toBeLessThan(1000);
      expect((await pool.query<{ commentary: string | null }>('SELECT commentary FROM balls WHERE match_id=$1 AND seq=11', [matchId])).rows[0]?.commentary).toBeNull();
      await waitUntil(async () => (await pool.query<{ commentary_source: string | null }>(
        'SELECT commentary_source FROM balls WHERE match_id=$1 AND seq=11', [matchId])).rows[0]?.commentary_source === 'fallback');
    } finally { await close(); vi.unstubAllGlobals(); }
  }, 15000);
});
