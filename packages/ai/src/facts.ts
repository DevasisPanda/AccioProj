import type { Pool } from 'pg';
import type { ExtrasType, Innings, Leader, Scoreboard } from '@krikbuzz/contracts';
import {
  computeExtras,
  computeFallOfWickets,
  computeOverTotals,
  computePartnerships,
  type Partnership,
} from '@krikbuzz/cricket';
import { readSnapshot, safeSequence } from '@krikbuzz/db';

interface StoredMatch {
  id: string;
  team_a: string;
  team_b: string;
  match_cycle: number;
  current_innings: Innings;
  overs_limit: number;
  last_seq: string;
}

export interface RecordedDelivery {
  seq: string | number;
  innings: Innings;
  over_number: number;
  ball_in_over: number;
  is_legal: boolean;
  striker_name: string;
  non_striker_name?: string;
  bowler_name: string;
  runs_off_bat: number;
  extras_runs: number;
  extras_type: ExtrasType;
  total_runs: number;
  is_wicket: boolean;
  dismissed_batter: string | null;
  score_after: Scoreboard;
}

export interface InningsFacts {
  innings: Innings;
  scoreboard: Scoreboard;
  extras: Record<ExtrasType, number>;
  overTotals: { over: number; runs: number; complete: boolean; wickets?: number; legalBalls?: number }[];
  falls: { seq: number; batter: string; runs: number; wickets: number }[];
  recent: {
    seq: number;
    overNumber?: number;
    striker: string;
    bowler: string;
    totalRuns: number;
    extrasType: ExtrasType;
    isWicket: boolean;
  }[];
  partnerships?: Partnership[];
}

export interface MatchFacts {
  matchId: string;
  matchCycle: number;
  visibleInnings: Innings;
  teamA: string;
  teamB: string;
  oversLimit: number;
  throughSeq: number;
  innings: InningsFacts[];
  leaderboard: Leader[];
}

export function deriveInningsFacts(
  deliveries: readonly RecordedDelivery[],
  oversLimit?: number,
): InningsFacts {
  if (!deliveries.length) throw new Error('No stored innings deliveries');
  const last = deliveries[deliveries.length - 1]!;
  const statsBalls = deliveries.map((row) => ({
    seq: safeSequence(row.seq),
    innings: row.innings,
    overNumber: row.over_number,
    ballInOver: row.ball_in_over,
    isLegal: row.is_legal,
    strikerName: row.striker_name,
    nonStrikerName: row.non_striker_name ?? '',
    runsOffBat: row.runs_off_bat,
    extrasRuns: row.extras_runs,
    extrasType: row.extras_type,
    totalRuns: row.total_runs,
    isWicket: row.is_wicket,
    dismissedBatter: row.dismissed_batter,
  }));

  const extras = computeExtras(statsBalls);
  const effectiveLimit = oversLimit ?? Math.max(...statsBalls.map((ball) => ball.overNumber), 1);
  const overTotals = computeOverTotals(statsBalls, effectiveLimit, last.score_after.inningsComplete)
    .map((entry) => ({
      over: entry.over,
      runs: entry.runs,
      complete: entry.complete,
      wickets: entry.wickets,
      legalBalls: entry.legalBalls,
    }));
  const falls = computeFallOfWickets(statsBalls).map((fall) => ({
    seq: fall.seq,
    batter: fall.batter,
    runs: fall.runs,
    wickets: fall.wicketNumber,
  }));
  const hasAllNonStrikers = deliveries.every((row) => typeof row.non_striker_name === 'string' && row.non_striker_name.length > 0);
  const partnerships = hasAllNonStrikers
    ? computePartnerships(statsBalls, last.score_after.inningsComplete)
    : undefined;

  return {
    innings: last.innings,
    scoreboard: last.score_after,
    extras,
    overTotals,
    falls,
    recent: deliveries.slice(-12).map((row) => ({
      seq: safeSequence(row.seq),
      overNumber: row.over_number,
      striker: row.striker_name,
      bowler: row.bowler_name,
      totalRuns: row.total_runs,
      extrasType: row.extras_type,
      isWicket: row.is_wicket,
    })),
    ...(partnerships ? { partnerships } : {}),
  };
}

export async function buildMatchFactSheet(pool: Pool, matchId: string): Promise<MatchFacts> {
  return readSnapshot(pool, async (client) => {
    const { rows } = await client.query<StoredMatch>(
      'SELECT id,team_a,team_b,match_cycle,current_innings,overs_limit,last_seq FROM matches WHERE id=$1',
      [matchId],
    );
    const match = rows[0];
    if (!match) throw new Error('Match not found');
    const throughSeq = safeSequence(match.last_seq);
    const deliveries = await client.query<RecordedDelivery>(
      `SELECT seq,innings,over_number,ball_in_over,is_legal,striker_name,non_striker_name,bowler_name,
              runs_off_bat,extras_runs,extras_type,total_runs,is_wicket,dismissed_batter,score_after
         FROM balls WHERE match_id=$1 AND match_cycle=$2 AND seq<=$3 ORDER BY seq`,
      [matchId, match.match_cycle, throughSeq],
    );
    const leaderboard = await client.query<{
      user_id: string;
      name: string;
      points: string;
      predictions_count: string;
      exact_hits: string;
    }>(
      `SELECT p.user_id,u.name,sum(p.points_awarded) AS points,count(*) AS predictions_count,
          count(*) FILTER(WHERE p.points_awarded=10) AS exact_hits
        FROM predictions p JOIN users u ON u.id=p.user_id
        WHERE p.match_id=$1 AND p.match_cycle=$2 AND p.status='scored'
        GROUP BY p.user_id,u.name ORDER BY points DESC,exact_hits DESC,min(p.created_at),p.user_id LIMIT 5`,
      [matchId, match.match_cycle],
    );
    const innings: InningsFacts[] = [];
    for (const index of [1, 2]) {
      const balls = deliveries.rows.filter((row) => row.innings === index);
      if (balls.length) innings.push(deriveInningsFacts(balls, match.overs_limit));
    }
    return {
      matchId,
      matchCycle: match.match_cycle,
      visibleInnings: match.current_innings,
      teamA: match.team_a,
      teamB: match.team_b,
      oversLimit: match.overs_limit,
      throughSeq,
      innings,
      leaderboard: leaderboard.rows.map((row) => ({
        userId: row.user_id,
        name: row.name,
        points: Number(row.points),
        predictionsCount: Number(row.predictions_count),
        exactHits: Number(row.exact_hits),
      })),
    };
  });
}

export async function closedInningsFacts(
  pool: Pool,
  matchId: string,
  cycle: number,
  innings: Innings,
  cutoff: number,
): Promise<InningsFacts> {
  return readSnapshot(pool, async (client) => {
    const matchRes = await client.query<{ overs_limit: number }>(
      'SELECT overs_limit FROM matches WHERE id=$1',
      [matchId],
    );
    const { rows } = await client.query<RecordedDelivery>(
      `SELECT seq,innings,over_number,ball_in_over,is_legal,striker_name,non_striker_name,bowler_name,
              runs_off_bat,extras_runs,extras_type,total_runs,is_wicket,dismissed_batter,score_after
         FROM balls WHERE match_id=$1 AND match_cycle=$2 AND innings=$3 AND seq<=$4 ORDER BY seq`,
      [matchId, cycle, innings, cutoff],
    );
    const facts = deriveInningsFacts(rows, matchRes.rows[0]?.overs_limit);
    if (facts.scoreboard.throughSeq !== cutoff || !facts.scoreboard.inningsComplete) {
      throw new Error('Invalid innings cutoff');
    }
    return facts;
  });
}
