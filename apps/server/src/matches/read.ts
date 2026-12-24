import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { Ball, BallEvent, Match, Scoreboard, Slot } from '@krikbuzz/contracts';
import { HttpError } from '../errors.js';

type Database = Pool | PoolClient;
export interface BallRow extends QueryResultRow {
  id: string; match_id: string; seq: string; match_cycle: number; innings: 1 | 2;
  over_number: number; ball_in_over: number; is_legal: boolean;
  striker_name: string; non_striker_name: string; bowler_name: string;
  runs_off_bat: number; extras_runs: number; extras_type: Ball['extrasType'];
  total_runs: number; is_wicket: boolean; wicket_type: Ball['wicketType'];
  dismissed_batter: string | null; commentary: string | null; created_at: Date;
  server_timestamp: string; score_after: Scoreboard; slot_after: Slot | null;
}
export function sequence(value: string | number): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error('Invalid stored sequence');
  return result;
}
export function toBall(row: BallRow): Ball {
  return {
    id: row.id, matchId: row.match_id, seq: sequence(row.seq), matchCycle: row.match_cycle,
    innings: row.innings, overNumber: row.over_number, ballInOver: row.ball_in_over,
    isLegal: row.is_legal, strikerName: row.striker_name, nonStrikerName: row.non_striker_name,
    bowlerName: row.bowler_name, runsOffBat: row.runs_off_bat, extrasRuns: row.extras_runs,
    extrasType: row.extras_type, totalRuns: row.total_runs, isWicket: row.is_wicket,
    wicketType: row.wicket_type, dismissedBatter: row.dismissed_batter, commentary: row.commentary,
    createdAt: row.created_at.toISOString(), serverTimestamp: sequence(row.server_timestamp),
  };
}
export function toBallEvent(row: BallRow): BallEvent {
  const ball = toBall(row);
  return { type: 'ball', matchId: ball.matchId, seq: ball.seq, serverTimestamp: ball.serverTimestamp,
    ball, scoreboard: row.score_after, nextPrediction: row.slot_after };
}
export interface MatchRow extends QueryResultRow {
  id: string; title: string; team_a: string; team_b: string; status: Match['status'];
  match_cycle: number; current_innings: 1 | 2; overs_limit: number; last_seq: string;
  score_state: unknown; next_prediction: Slot | null; roster_version: number; next_delivery_at: Date;
}
export async function getMatch(db: Database, id: string): Promise<MatchRow> {
  const { rows } = await db.query<MatchRow>('SELECT * FROM matches WHERE id=$1', [id]);
  if (!rows[0]) throw new HttpError(404, 'Match not found');
  return rows[0];
}
export function emptyScore(row: MatchRow): Scoreboard {
  return { matchCycle: row.match_cycle, innings: row.current_innings, throughSeq: 0,
    battingTeam: row.team_a, bowlingTeam: row.team_b, runs: 0, wickets: 0, legalBalls: 0,
    overs: '0.0', crr: 0, target: null, requiredRate: null, inningsComplete: false,
    cycleComplete: false, batters: [], bowlers: [] };
}
export async function listMatches(pool: Pool): Promise<Match[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query<MatchRow>('SELECT * FROM matches ORDER BY id');
    const result: Match[] = [];
    for (const row of rows) {
      const lastSeq = sequence(row.last_seq);
      const recent = await client.query<BallRow>('SELECT * FROM balls WHERE match_id=$1 AND seq <= $2 ORDER BY seq DESC LIMIT 24', [row.id, lastSeq]);
      result.push({
        id: row.id, title: row.title, teamA: row.team_a, teamB: row.team_b, status: row.status,
        matchCycle: row.match_cycle, currentInnings: row.current_innings, oversLimit: row.overs_limit,
        latestSeq: lastSeq, scoreboard: recent.rows[0]?.score_after ?? emptyScore(row),
        recentBalls: recent.rows.reverse().map(toBall), nextPrediction: row.next_prediction,
      });
    }
    await client.query('COMMIT');
    return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
export async function readEvents(db: Database, matchId: string, since: number, through: number, limit = 256) {
  const { rows } = await db.query<BallRow>('SELECT * FROM balls WHERE match_id=$1 AND seq>$2 AND seq<=$3 ORDER BY seq LIMIT $4',
    [matchId, since, through, limit]);
  return rows.map(toBallEvent);
}
export async function readBalls(pool: Pool, matchId: string, since: number): Promise<Ball[]> {
  const through = sequence((await getMatch(pool, matchId)).last_seq);
  const result: Ball[] = [];
  while (since < through) {
    const page = await readEvents(pool, matchId, since, through);
    if (!page.length) throw new Error('Missing committed delivery');
    result.push(...page.map(event => event.ball));
    since = page[page.length - 1].seq;
  }
  return result;
}
