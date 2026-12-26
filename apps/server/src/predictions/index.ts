import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { randomUUID } from 'node:crypto';
import { PredictionInputSchema, type Prediction, type Leader, type PersonalRankResponse, type Slot, type Bucket, type User } from '@krikbuzz/contracts';
import { HttpError, isUniqueViolation } from '../errors.js';
import { getMatch } from '../matches/read.js';
import { withTransaction } from '@krikbuzz/db';

interface PredictionRow extends QueryResultRow {
  id: string; match_id: string; match_cycle: number; innings: 1 | 2; over_number: number;
  bucket: Bucket; status: Prediction['status']; points_awarded: Prediction['pointsAwarded'];
  created_at: Date; scored_at: Date | null;
}
const locked = 'Predictions for this over are locked';
const duplicate = 'Prediction already submitted for this over';
function view(row: PredictionRow): Prediction {
  return { id: row.id, matchId: row.match_id, matchCycle: row.match_cycle, innings: row.innings,
    over: row.over_number, bucket: row.bucket, status: row.status, pointsAwarded: row.points_awarded,
    scoredAt: row.scored_at?.toISOString() ?? null, createdAt: row.created_at.toISOString() };
}
export async function submitPrediction(pool: Pool, id: string, user: User, input: unknown, cycleHeader?: string) {
  const pick = PredictionInputSchema.parse(input);
  try {
    return await withTransaction(pool, async client => {
      // FOR SHARE lets concurrent fan predictions proceed in parallel while still
      // conflicting with appendBall's FOR UPDATE lock so F3 ordering is preserved.
      const { rows } = await client.query<{ next_prediction: Slot | null; overs_limit: number }>('SELECT next_prediction,overs_limit FROM matches WHERE id=$1 FOR SHARE', [id]);
      const match = rows[0];
      if (!match) throw new HttpError(404, 'Match not found');
      if (pick.over > match.overs_limit) throw new HttpError(400, 'Invalid over');
      const slot = match.next_prediction;
      if (!slot || slot.innings !== pick.innings || slot.over !== pick.over || (cycleHeader !== undefined && cycleHeader !== String(slot.matchCycle))) throw new HttpError(409, locked);
      const existing = await client.query('SELECT 1 FROM balls WHERE match_id=$1 AND match_cycle=$2 AND innings=$3 AND over_number=$4 LIMIT 1',
        [id, slot.matchCycle, slot.innings, slot.over]);
      if (existing.rowCount) throw new HttpError(409, locked);
      const inserted = await client.query<PredictionRow>(
        "INSERT INTO predictions (id,match_id,match_cycle,user_id,innings,over_number,bucket,status) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *",
        [randomUUID(), id, slot.matchCycle, user.id, pick.innings, pick.over, pick.bucket]);
      return view(inserted.rows[0]);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, duplicate);
    throw error;
  }
}
export async function leaderboard(db: Pool | PoolClient, id: string, cycle?: number): Promise<Leader[]> {
  const matchCycle = cycle ?? (await getMatch(db, id)).match_cycle;
  const { rows } = await db.query<Leader>(`
    SELECT p.user_id AS "userId", u.name, SUM(p.points_awarded)::int AS points,
      COUNT(*)::int AS "predictionsCount", COUNT(*) FILTER (WHERE p.points_awarded=10)::int AS "exactHits"
    FROM predictions p JOIN users u ON u.id=p.user_id
    WHERE p.match_id=$1 AND p.match_cycle=$2 AND p.status='scored'
    GROUP BY p.user_id,u.name
    ORDER BY points DESC, "exactHits" DESC, MIN(p.created_at), p.user_id ASC LIMIT 50`, [id, matchCycle]);
  return rows;
}
export async function personalRank(
  db: Pool | PoolClient,
  id: string,
  userId: string,
  cycle?: number,
): Promise<PersonalRankResponse> {
  const matchCycle = cycle ?? (await getMatch(db, id)).match_cycle;
  const { rows } = await db.query<{
    total_ranked: number;
    rank: number | null;
    points: number;
    predictions_count: number;
    exact_hits: number;
    adjacent_hits: number;
    misses: number;
  }>(`
    WITH ranked AS (
      SELECT p.user_id,
        SUM(p.points_awarded)::int AS points,
        COUNT(*)::int AS predictions_count,
        COUNT(*) FILTER (WHERE p.points_awarded = 10)::int AS exact_hits,
        COUNT(*) FILTER (WHERE p.points_awarded = 3)::int AS adjacent_hits,
        COUNT(*) FILTER (WHERE p.points_awarded = 0)::int AS misses,
        ROW_NUMBER() OVER (
          ORDER BY SUM(p.points_awarded) DESC,
            COUNT(*) FILTER (WHERE p.points_awarded = 10) DESC,
            MIN(p.created_at) ASC,
            p.user_id ASC
        )::int AS rank
      FROM predictions p
      WHERE p.match_id = $1 AND p.match_cycle = $2 AND p.status = 'scored'
      GROUP BY p.user_id
    )
    SELECT
      (SELECT COUNT(*)::int FROM ranked) AS total_ranked,
      me.rank,
      COALESCE(me.points, 0)::int AS points,
      COALESCE(me.predictions_count, 0)::int AS predictions_count,
      COALESCE(me.exact_hits, 0)::int AS exact_hits,
      COALESCE(me.adjacent_hits, 0)::int AS adjacent_hits,
      COALESCE(me.misses, 0)::int AS misses
    FROM (SELECT 1) anchor
    LEFT JOIN ranked me ON me.user_id = $3
  `, [id, matchCycle, userId]);

  const summary = rows[0]!;
  let currentStreak = 0;
  if (summary.predictions_count > 0) {
    const scored = await db.query<{ points_awarded: number }>(
      `SELECT points_awarded FROM predictions
       WHERE match_id = $1 AND match_cycle = $2 AND user_id = $3 AND status = 'scored'
       ORDER BY scored_at DESC, innings DESC, over_number DESC, id DESC`,
      [id, matchCycle, userId],
    );
    for (const row of scored.rows) {
      if (row.points_awarded === 10) currentStreak += 1;
      else break;
    }
  }
  const accuracyPct = summary.predictions_count > 0
    ? Math.round((summary.exact_hits / summary.predictions_count) * 1000) / 10
    : 0;

  return {
    matchCycle,
    rank: summary.rank ?? null,
    points: summary.points,
    predictionsCount: summary.predictions_count,
    exactHits: summary.exact_hits,
    adjacentHits: summary.adjacent_hits,
    misses: summary.misses,
    currentStreak,
    accuracyPct,
    totalRanked: summary.total_ranked,
  };
}
export async function predictionHistory(pool: Pool, id: string, userId: string) {
  const match = await getMatch(pool, id);
  const { rows } = await pool.query<PredictionRow>(
    'SELECT * FROM predictions WHERE match_id=$1 AND user_id=$2 AND match_cycle BETWEEN $3 AND $4 ORDER BY created_at DESC,id',
    [id, userId, Math.max(1, match.match_cycle - 1), match.match_cycle + 1]);
  return rows.map(view);
}
export function bucketIndex(bucket: Bucket): number { return ['0-5','6-10','11+'].indexOf(bucket); }
export function actualBucket(runs: number): Bucket { return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+'; }
export function scorePick(pick: Bucket, actual: Bucket): 0 | 3 | 10 {
  const distance = Math.abs(bucketIndex(pick) - bucketIndex(actual));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}
export async function settleOver(client: PoolClient, id: string, cycle: number, innings: number, over: number, terminal: boolean) {
  const totals = await client.query<{ runs: number }>('SELECT COALESCE(SUM(total_runs),0)::int AS runs FROM balls WHERE match_id=$1 AND match_cycle=$2 AND innings=$3 AND over_number=$4',
    [id, cycle, innings, over]);
  const actual = actualBucket(totals.rows[0].runs);
  await client.query(`UPDATE predictions SET status='scored', scored_at=clock_timestamp(),
      points_awarded=CASE bucket WHEN '0-5' THEN $5::integer WHEN '6-10' THEN $6::integer ELSE $7::integer END
      WHERE match_id=$1 AND match_cycle=$2 AND innings=$3 AND over_number=$4 AND status='pending'`,
    [id, cycle, innings, over, scorePick('0-5', actual), scorePick('6-10', actual), scorePick('11+', actual)]);
  if (terminal) await client.query("UPDATE predictions SET status='void' WHERE match_id=$1 AND match_cycle=$2 AND innings=$3 AND status='pending'", [id, cycle, innings]);
}
