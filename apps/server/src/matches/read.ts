import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type {
  Ball, BallEvent, BallsPageResponse, Innings, InningsScorecardResponse, Match, Scoreboard, Slot,
} from '@krikbuzz/contracts';
import {
  computeExtras, computeFallOfWickets, computeOverTotals, computePartnerships, computeScoringMix, predictNextCrease,
} from '@krikbuzz/cricket';
import { HttpError } from '../errors.js';

type Database = Pool | PoolClient;

export const BALL_PAGE_SIZE = 256;

export class HistoryIntegrityError extends HttpError {
  constructor(
    public readonly matchId: string,
    public readonly expectedSeq: number,
    public readonly actualSeq: number | null,
  ) {
    super(503, 'Match history integrity check failed');
    this.name = 'HistoryIntegrityError';
    console.error('history_integrity_failed', { matchId, expectedSeq, actualSeq });
  }
}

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
  return {
    type: 'ball', matchId: ball.matchId, seq: ball.seq, serverTimestamp: ball.serverTimestamp,
    ball, scoreboard: row.score_after, nextPrediction: row.slot_after,
  };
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
  return {
    matchCycle: row.match_cycle, innings: row.current_innings, throughSeq: 0,
    battingTeam: row.team_a, bowlingTeam: row.team_b, runs: 0, wickets: 0, legalBalls: 0,
    overs: '0.0', crr: 0, target: null, requiredRate: null, inningsComplete: false,
    cycleComplete: false, batters: [], bowlers: [],
  };
}

export async function listMatches(pool: Pool): Promise<Match[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query<MatchRow>('SELECT * FROM matches ORDER BY id');
    const result: Match[] = [];
    for (const row of rows) {
      const lastSeq = sequence(row.last_seq);
      const recent = await client.query<BallRow>(
        'SELECT * FROM balls WHERE match_id=$1 AND seq <= $2 ORDER BY seq DESC LIMIT 24',
        [row.id, lastSeq],
      );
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

export async function readEvents(
  db: Database,
  matchId: string,
  since: number,
  through: number,
  limit = BALL_PAGE_SIZE,
): Promise<BallEvent[]> {
  const { rows } = await db.query<BallRow>(
    'SELECT * FROM balls WHERE match_id=$1 AND seq>$2 AND seq<=$3 ORDER BY seq LIMIT $4',
    [matchId, since, through, limit],
  );
  return rows.map(toBallEvent);
}

function assertContiguousPage(matchId: string, page: BallEvent[], startExpected: number): number {
  let expected = startExpected;
  for (const event of page) {
    if (event.seq !== expected) {
      throw new HistoryIntegrityError(matchId, expected, event.seq);
    }
    expected += 1;
  }
  return expected;
}

export async function readBalls(
  pool: Pool,
  matchId: string,
  since: number,
  pageSize = BALL_PAGE_SIZE,
): Promise<Ball[]> {
  const through = sequence((await getMatch(pool, matchId)).last_seq);
  if (since >= through) return [];

  const result: Ball[] = [];
  let cursor = since;
  let expected = since + 1;

  while (cursor < through) {
    const page = await readEvents(pool, matchId, cursor, through, pageSize);
    if (!page.length) {
      throw new HistoryIntegrityError(matchId, expected, null);
    }
    expected = assertContiguousPage(matchId, page, expected);
    for (const event of page) result.push(event.ball);
    cursor = expected - 1;
  }

  if (expected - 1 !== through) {
    throw new HistoryIntegrityError(matchId, expected, through);
  }
  return result;
}

async function writeChunk(res: ServerResponse, chunk: string, isAborted: () => boolean): Promise<boolean> {
  if (isAborted() || res.destroyed || res.writableEnded) return false;
  if (res.write(chunk)) return true;
  await new Promise<void>((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      res.off('error', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);
    res.once('error', done);
  });
  return !isAborted() && !res.destroyed && !res.writableEnded;
}

/**
 * Streams {"balls":[...]} with keyset paging, strict per-row and cross-page sequence
 * contiguity checks, backpressure, and client-disconnect cancellation.
 * Any integrity failure before headers flush throws HistoryIntegrityError (HTTP 503);
 * after streaming starts, the socket is destroyed so truncated JSON never looks valid.
 */
export async function streamBalls(
  pool: Pool,
  req: IncomingMessage,
  res: ServerResponse,
  matchId: string,
  since: number,
  pageSize = BALL_PAGE_SIZE,
): Promise<void> {
  const through = sequence((await getMatch(pool, matchId)).last_seq);
  if (since >= through) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end('{"balls":[]}');
    return;
  }

  // Validate the first page before committing HTTP 200 headers.
  let expected = since + 1;
  const firstPage = await readEvents(pool, matchId, since, through, pageSize);
  if (!firstPage.length) {
    throw new HistoryIntegrityError(matchId, expected, null);
  }
  expected = assertContiguousPage(matchId, firstPage, expected);
  let cursor = expected - 1;

  // For single-page responses, complete integrity checks before sending headers.
  if (cursor >= through) {
    const payload = JSON.stringify({ balls: firstPage.map((event) => event.ball) });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(payload);
    return;
  }

  let closed = false;
  const onClose = () => {
    if (!res.writableEnded) closed = true;
  };
  res.on('close', onClose);
  const isAborted = () => closed || res.destroyed || req.destroyed;

  try {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (!(await writeChunk(res, '{"balls":[', isAborted))) return;
    let firstItem = true;
    for (const event of firstPage) {
      const piece = (firstItem ? '' : ',') + JSON.stringify(event.ball);
      firstItem = false;
      if (!(await writeChunk(res, piece, isAborted))) return;
    }

    while (cursor < through) {
      if (isAborted()) return;
      const page = await readEvents(pool, matchId, cursor, through, pageSize);
      if (!page.length) {
        throw new HistoryIntegrityError(matchId, expected, null);
      }
      expected = assertContiguousPage(matchId, page, expected);
      for (const event of page) {
        const piece = ',' + JSON.stringify(event.ball);
        if (!(await writeChunk(res, piece, isAborted))) return;
      }
      cursor = expected - 1;
    }

    if (expected - 1 !== through) {
      throw new HistoryIntegrityError(matchId, expected, through);
    }

    if (await writeChunk(res, ']}', isAborted)) {
      res.end();
      if (!res.writableFinished) await once(res, 'finish').catch(() => {});
    }
  } catch (error) {
    if (!res.headersSent) throw error;
    res.destroy(error instanceof Error ? error : new Error('Ball stream aborted'));
  } finally {
    res.off('close', onClose);
  }
}

/**
 * Bounded keyset pagination returning balls in ascending sequence order for "Load older".
 */
export async function readBallsPage(
  pool: Pool,
  matchId: string,
  before: number | undefined,
  limit = 50,
): Promise<BallsPageResponse> {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const head = sequence((await getMatch(pool, matchId)).last_seq);
  if (head === 0) {
    return { balls: [], hasMore: false, nextBefore: null };
  }
  const upperExclusive = before === undefined ? head + 1 : Math.min(before, head + 1);
  const { rows } = await pool.query<BallRow>(
    'SELECT * FROM balls WHERE match_id=$1 AND seq<$2 ORDER BY seq DESC LIMIT $3',
    [matchId, upperExclusive, safeLimit + 1],
  );
  const hasMore = rows.length > safeLimit;
  const slice = rows.slice(0, safeLimit).reverse();
  const events = slice.map(toBallEvent);
  if (events.length > 0) {
    assertContiguousPage(matchId, events, events[0]!.seq);
    if (before === undefined && events[events.length - 1]!.seq !== head) {
      throw new HistoryIntegrityError(matchId, head, events[events.length - 1]!.seq);
    }
  }
  const balls = events.map((event) => event.ball);
  return {
    balls,
    hasMore,
    nextBefore: hasMore && balls.length > 0 ? balls[0]!.seq : null,
  };
}

function authoritativeCreaseFromState(
  scoreState: unknown,
  matchCycle: number,
  innings: Innings,
  lastSeq: number,
): InningsScorecardResponse['activeCrease'] {
  if (!scoreState || typeof scoreState !== 'object') return undefined as unknown as null;
  const record = scoreState as Record<string, unknown>;
  const sb = record.scoreboard as Record<string, unknown> | undefined;
  if (
    !sb
    || sb.matchCycle !== matchCycle
    || sb.innings !== innings
    || sb.throughSeq !== lastSeq
  ) {
    return undefined as unknown as null;
  }
  const striker = typeof record.strikerName === 'string' && record.strikerName.length > 0 ? record.strikerName : null;
  const nonStriker = typeof record.nonStrikerName === 'string' && record.nonStrikerName.length > 0 ? record.nonStrikerName : null;
  const bowler = typeof record.bowlerName === 'string' && record.bowlerName.length > 0 ? record.bowlerName : null;
  return { strikerName: striker, nonStrikerName: nonStriker, bowlerName: bowler };
}

/**
 * Returns complete cycle- and innings-scoped derived statistics from a single repeatable-read
 * snapshot, bounded to one innings (never scanning prior cycles or full demo history).
 */
export async function readInningsScorecard(
  pool: Pool,
  matchId: string,
  requestedCycle?: number,
  requestedInnings?: Innings,
): Promise<InningsScorecardResponse> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const match = await getMatch(client, matchId);
    const matchCycle = requestedCycle ?? match.match_cycle;
    const innings = requestedInnings ?? match.current_innings;
    const isCurrent = matchCycle === match.match_cycle && innings === match.current_innings;
    const matchHead = sequence(match.last_seq);

    const { rows } = await client.query<BallRow>(
      `SELECT * FROM balls
       WHERE match_id=$1 AND match_cycle=$2 AND innings=$3
       ORDER BY seq`,
      [matchId, matchCycle, innings],
    );

    if (!rows.length) {
      await client.query('COMMIT');
      return {
        matchId: match.id,
        matchCycle,
        innings,
        throughSeq: isCurrent ? matchHead : 0,
        available: false,
        scoreboard: null,
        extras: { none: 0, wide: 0, no_ball: 0, bye: 0, leg_bye: 0, total: 0 },
        falls: [],
        partnerships: [],
        overTotals: [],
        scoringMix: { dots: 0, onesTwosThrees: 0, fours: 0, sixes: 0, extras: 0 },
        activeCrease: null,
      };
    }

    const firstSeq = sequence(rows[0]!.seq);
    const events = rows.map(toBallEvent);
    assertContiguousPage(matchId, events, firstSeq);
    const lastRow = rows[rows.length - 1]!;
    const lastSeq = sequence(lastRow.seq);
    if (isCurrent && lastSeq !== matchHead) {
      throw new HistoryIntegrityError(matchId, matchHead, lastSeq);
    }

    const balls = events.map((event) => event.ball);
    const scoreboard = lastRow.score_after;
    const extrasRaw = computeExtras(balls);
    const extras = {
      ...extrasRaw,
      total: extrasRaw.wide + extrasRaw.no_ball + extrasRaw.bye + extrasRaw.leg_bye,
    };
    let activeCrease: InningsScorecardResponse['activeCrease'] = null;
    if (isCurrent && !scoreboard.inningsComplete && !scoreboard.cycleComplete) {
      const fromState = authoritativeCreaseFromState(match.score_state, matchCycle, innings, lastSeq);
      activeCrease = fromState !== (undefined as unknown as null)
        ? fromState
        : predictNextCrease(balls[balls.length - 1]!, scoreboard);
    }

    await client.query('COMMIT');
    return {
      matchId: match.id,
      matchCycle,
      innings,
      throughSeq: lastSeq,
      available: true,
      scoreboard,
      extras,
      falls: computeFallOfWickets(balls),
      partnerships: computePartnerships(balls, scoreboard.inningsComplete),
      overTotals: computeOverTotals(balls, match.overs_limit, scoreboard.inningsComplete),
      scoringMix: computeScoringMix(balls),
      activeCrease,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
