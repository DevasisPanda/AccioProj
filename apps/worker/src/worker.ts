import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Ball, Innings, MatchEvent, Scoreboard, Summary } from '@krikbuzz/contracts';
import { safeSequence, withTransaction } from '@krikbuzz/db';
import { commentBall, closedInningsFacts, summarizeInnings } from '@krikbuzz/ai';
import type { AppConfig } from '../../../infra/config.js';
import { RetryablePushError, sendWicketPush } from './jobs/push.js';

type JobKind = 'commentary' | 'summary' | 'push';
interface Job {
  id: string; kind: JobKind; match_id: string; match_cycle: number; innings: Innings;
  through_seq: string; lease_owner: string; attempts: number;
}

async function claim(pool: Pool, kind: JobKind, matchId?: string): Promise<Job | undefined> {
  const lease = randomUUID();
  const { rows } = await pool.query<Job>(
    `UPDATE jobs SET state='running',lease_owner=$2,lease_until=clock_timestamp()+interval '45 seconds',attempts=attempts+1
     WHERE id=(SELECT id FROM jobs WHERE kind=$1 AND available_at<=clock_timestamp()
       AND ($3::text IS NULL OR match_id=$3)
       AND (state='pending' OR (state='running' AND lease_until<clock_timestamp()))
       ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [kind, lease, matchId ?? null]);
  return rows[0];
}

async function enqueue(client: PoolClient, key: string, seq: number, event: MatchEvent): Promise<void> {
  await client.query(
    'INSERT INTO outbox(event_key,match_id,kind,related_seq,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT(event_key) DO NOTHING',
    [key, event.matchId, event.type, seq, JSON.stringify(event)]);
}

async function complete(
  pool: Pool, job: Job, result: (client: PoolClient) => Promise<void>,
): Promise<void> {
  await withTransaction(pool, async (client) => {
    const current = await client.query(
      `SELECT id FROM jobs WHERE id=$1 AND state='running' AND lease_owner=$2 AND lease_until>clock_timestamp() FOR UPDATE`,
      [job.id, job.lease_owner]);
    if (!current.rowCount) return;
    await result(client);
    await client.query(
      "UPDATE jobs SET state='completed',completed_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL,last_error_code=NULL WHERE id=$1",
      [job.id]);
  });
}

interface CommentaryRow {
  striker_name: string; non_striker_name: string; bowler_name: string; runs_off_bat: number; extras_runs: number;
  extras_type: Ball['extrasType']; is_wicket: boolean; wicket_type: Ball['wicketType']; dismissed_batter: string | null;
  over_number: number; ball_in_over: number; score_after: Scoreboard; commentary: string | null; overs_limit: number;
}

async function processCommentary(pool: Pool, job: Job, config: AppConfig): Promise<void> {
  const seq = safeSequence(job.through_seq);
  const { rows } = await pool.query<CommentaryRow>(
    `SELECT b.striker_name,b.non_striker_name,b.bowler_name,b.runs_off_bat,b.extras_runs,b.extras_type,b.is_wicket,b.wicket_type,
     b.dismissed_batter,b.over_number,b.ball_in_over,b.score_after,b.commentary,m.overs_limit
     FROM balls b JOIN matches m ON m.id=b.match_id
     WHERE b.match_id=$1 AND b.seq=$2 AND b.match_cycle=$3 AND b.innings=$4`,
    [job.match_id, seq, job.match_cycle, job.innings]);
  const row = rows[0];
  if (!row) throw new Error('Missing commentary delivery');
  if (row.commentary !== null) return complete(pool, job, async () => {});
  const result = await commentBall({
    strikerName: row.striker_name, nonStrikerName: row.non_striker_name, bowlerName: row.bowler_name,
    runsOffBat: row.runs_off_bat, extrasRuns: row.extras_runs, extrasType: row.extras_type,
    isWicket: row.is_wicket, wicketType: row.wicket_type, dismissedBatter: row.dismissed_batter,
    overNumber: row.over_number, ballInOver: row.ball_in_over,
  }, row.score_after, config, { oversLimit: row.overs_limit });
  await complete(pool, job, async (client) => {
    const updated = await client.query(
      'UPDATE balls SET commentary=$3,commentary_source=$4 WHERE match_id=$1 AND seq=$2 AND commentary IS NULL RETURNING seq',
      [job.match_id, seq, result.commentary, result.source]);
    if (updated.rowCount) await enqueue(client, `commentary/${job.match_id}/${seq}`, seq,
      { type: 'commentary', matchId: job.match_id, seq, commentary: result.commentary });
  });
  console.info('commentary_completed', { seq, source: result.source });
}

async function processSummary(pool: Pool, job: Job, config: AppConfig): Promise<void> {
  const seq = safeSequence(job.through_seq);
  const [facts, matchMeta] = await Promise.all([
    closedInningsFacts(pool, job.match_id, job.match_cycle, job.innings, seq),
    pool.query<{ overs_limit: number }>('SELECT overs_limit FROM matches WHERE id=$1', [job.match_id]),
  ]);
  const text = await summarizeInnings(facts, config, matchMeta.rows[0]?.overs_limit);
  await complete(pool, job, async (client) => {
    const { rows } = await client.query<{ created_at: Date }>(
      `INSERT INTO innings_summaries(match_id,match_cycle,innings,through_seq,summary_text,highlights_json)
       VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(match_id,match_cycle,innings) DO NOTHING RETURNING created_at`,
      [job.match_id, job.match_cycle, job.innings, seq, text.summaryText, JSON.stringify(text.highlights)]);
    if (!rows[0]) return;
    const summary: Summary = {
      matchId: job.match_id, matchCycle: job.match_cycle, innings: job.innings, throughSeq: seq,
      summaryText: text.summaryText, highlights: text.highlights, createdAt: rows[0].created_at.toISOString(),
    };
    await enqueue(client, `summary/${job.match_id}/${job.match_cycle}/${job.innings}`, seq,
      { type: 'innings_summary', matchId: job.match_id, matchCycle: job.match_cycle, innings: job.innings, summary });
  });
  console.info('summary_completed', { seq, source: text.source });
}

async function runJob(pool: Pool, job: Job, config: AppConfig): Promise<void> {
  try {
    if (job.kind === 'commentary') await processCommentary(pool, job, config);
    else if (job.kind === 'summary') await processSummary(pool, job, config);
    else {
      await sendWicketPush(pool, config, job.match_id, safeSequence(job.through_seq));
      await complete(pool, job, async () => {});
    }
  } catch (error) {
    const baseDelay = Math.min(30, 2 ** job.attempts);
    const delay = error instanceof RetryablePushError && error.retryAfterSeconds !== null
      ? Math.min(60, Math.max(baseDelay, error.retryAfterSeconds))
      : baseDelay;
    await pool.query(
      `UPDATE jobs SET state=CASE WHEN attempts>=8 THEN 'failed' ELSE 'pending' END,
       available_at=clock_timestamp()+($3::integer*interval '1 second'),lease_owner=NULL,lease_until=NULL,last_error_code='job_retry'
       WHERE id=$1 AND lease_owner=$2 AND state='running'`, [job.id, job.lease_owner, delay]);
    console.warn('worker_job_retry', { kind: job.kind, attempts: job.attempts });
  }
}

async function repairMissingJobs(pool: Pool, matchId?: string): Promise<void> {
  // A dispatched outbox row proves the ball was handed off. Bound repair to the recent
  // 500-seq window per match so cost remains O(1) as match history grows.
  await pool.query(`INSERT INTO jobs(job_key,kind,match_id,match_cycle,innings,through_seq,state)
    SELECT 'commentary/'||b.match_id||'/'||b.seq,'commentary',b.match_id,b.match_cycle,b.innings,b.seq,'pending'
    FROM balls b
    JOIN matches m ON m.id=b.match_id
    JOIN outbox o ON o.match_id=b.match_id AND o.related_seq=b.seq AND o.kind='ball'
    WHERE b.commentary IS NULL
      AND b.seq > GREATEST(0, m.last_seq - 500)
      AND o.dispatched_at IS NOT NULL
      AND ($1::text IS NULL OR b.match_id=$1)
    ON CONFLICT(job_key) DO NOTHING`, [matchId ?? null]);
  await pool.query(`INSERT INTO jobs(job_key,kind,match_id,match_cycle,innings,through_seq,state)
    SELECT 'summary/'||b.match_id||'/'||b.match_cycle||'/'||b.innings,'summary',b.match_id,b.match_cycle,b.innings,b.seq,'pending'
    FROM balls b
    JOIN matches m ON m.id=b.match_id
    JOIN outbox o ON o.match_id=b.match_id AND o.related_seq=b.seq AND o.kind='ball'
    WHERE (b.score_after->>'inningsComplete')::boolean
      AND b.seq > GREATEST(0, m.last_seq - 500)
      AND o.dispatched_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM innings_summaries s
        WHERE s.match_id=b.match_id AND s.match_cycle=b.match_cycle AND s.innings=b.innings
      )
      AND ($1::text IS NULL OR b.match_id=$1)
    ON CONFLICT(job_key) DO NOTHING`, [matchId ?? null]);
}

/**
 * Prunes dispatched outbox rows older than 24 hours in bounded batches, preserving
 * rows whose delivery still awaits commentary as well as all historical domain tables.
 */
export async function compactOperationalRows(pool: Pool, batchSize = 500): Promise<{ deletedOutbox: number }> {
  const limit = Math.max(1, Math.min(5000, batchSize));
  const result = await pool.query(
    `DELETE FROM outbox
     WHERE id IN (
       SELECT o.id FROM outbox o
       WHERE o.dispatched_at IS NOT NULL
         AND o.dispatched_at < clock_timestamp() - interval '24 hours'
         AND (
           o.related_seq IS NULL
           OR NOT EXISTS (
             SELECT 1 FROM balls b
             WHERE b.match_id=o.match_id AND b.seq=o.related_seq AND b.commentary IS NULL
           )
         )
       ORDER BY o.dispatched_at, o.id
       LIMIT $1
     )`,
    [limit],
  );
  return { deletedOutbox: result.rowCount ?? 0 };
}

/** Independent bounded loops leave interactive requests and the ball relay free of model latency. */
export function startWorker(pool: Pool, config: AppConfig, options: { matchId?: string } = {}): () => Promise<void> {
  let closed = false;
  const active = new Map<number, Promise<void>>();
  const kinds: JobKind[] = ['commentary', 'commentary', 'summary', 'push'];
  const poll = () => {
    if (closed) return;
    for (const [index, kind] of kinds.entries()) {
      if (active.has(index)) continue;
      active.set(index, (async () => {
        try {
          const job = await claim(pool, kind, options.matchId);
          if (job) await runJob(pool, job, config);
        } catch { console.warn('worker_poll_failed', { kind }); }
        finally { active.delete(index); }
      })());
    }
  };
  const repair = () => {
    if (closed || active.has(-1)) return;
    active.set(-1, repairMissingJobs(pool, options.matchId).catch(() => console.warn('worker_repair_failed')).finally(() => active.delete(-1)));
  };
  const compact = () => {
    if (closed || active.has(-2)) return;
    active.set(-2, compactOperationalRows(pool).then(() => {}).catch(() => console.warn('worker_compact_failed')).finally(() => active.delete(-2)));
  };
  const timer = setInterval(poll, 200);
  const repairTimer = setInterval(repair, 30000);
  const compactTimer = setInterval(compact, 3_600_000);
  repair();
  poll();
  return async () => {
    closed = true;
    clearInterval(timer);
    clearInterval(repairTimer);
    clearInterval(compactTimer);
    await Promise.allSettled([...active.values()]);
  };
}
