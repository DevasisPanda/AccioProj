import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { initialState, generateDelivery, applyDelivery, type MatchState, type Player } from '@krikbuzz/cricket';
import { lockMatch, withTransaction, type MatchRow } from '@krikbuzz/db';
import type { Ball, BallEvent } from '@krikbuzz/contracts';
import { settleOver, leaderboard } from '../predictions/index.js';
import { enqueueEvent } from '../realtime/outbox.js';
import { HttpError } from '../errors.js';

async function loadState(client: PoolClient, row: MatchRow): Promise<MatchState> {
  if (row.score_state) return row.score_state as MatchState;
  const { rows } = await client.query<{ team: string; player_name: string; can_bowl: boolean }>(
    'SELECT team,player_name,can_bowl FROM rosters WHERE match_id=$1 AND version=$2 ORDER BY position', [row.id, row.roster_version]);
  const players = (team: string): Player[] => rows.filter(item => item.team === team).map(item => ({ name: item.player_name, canBowl: item.can_bowl }));
  return initialState({ matchId: row.id, teamA: row.team_a, teamB: row.team_b, oversLimit: row.overs_limit,
    rosterA: players(row.team_a), rosterB: players(row.team_b) });
}
export async function appendBall(pool: Pool, matchId: string, source: 'scheduled' | 'manual', intervalMs: number): Promise<BallEvent | null> {
  return withTransaction(pool, async client => {
    const match = await lockMatch(client, matchId);
    if (!match) throw new HttpError(404, 'Match not found');
    const { rows } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    if (source === 'scheduled' && match.next_delivery_at > rows[0].now) return null;
    const state = await loadState(client, match);
    const delivery = generateDelivery(state);
    if (delivery.seq !== Number(match.last_seq) + 1) throw new Error('Stored match head differs from generated sequence');
    const change = applyDelivery(state, delivery);
    const serverTimestamp = Date.now();
    const ball: Ball = { ...delivery, id: randomUUID(), commentary: null, serverTimestamp, createdAt: new Date(serverTimestamp).toISOString() };
    const event: BallEvent = { type: 'ball', matchId, seq: ball.seq, ball, scoreboard: change.scoreboard, serverTimestamp, nextPrediction: change.nextPrediction };
    await client.query(`INSERT INTO balls (
      id,match_id,seq,match_cycle,innings,over_number,ball_in_over,is_legal,striker_name,non_striker_name,bowler_name,roster_version,
      runs_off_bat,extras_runs,extras_type,total_runs,is_wicket,wicket_type,dismissed_batter,score_after,slot_after,created_at,server_timestamp)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
      [ball.id,matchId,ball.seq,ball.matchCycle,ball.innings,ball.overNumber,ball.ballInOver,ball.isLegal,ball.strikerName,ball.nonStrikerName,
       ball.bowlerName,match.roster_version,ball.runsOffBat,ball.extrasRuns,ball.extrasType,ball.totalRuns,ball.isWicket,ball.wicketType,ball.dismissedBatter,
       JSON.stringify(change.scoreboard),change.nextPrediction ? JSON.stringify(change.nextPrediction) : null,ball.createdAt,serverTimestamp]);
    await client.query(`UPDATE matches SET last_seq=$2, match_cycle=$3, current_innings=$4, score_state=$5,
      next_prediction=$6,next_delivery_at=CASE WHEN $7 THEN clock_timestamp()+($8::int * interval '1 millisecond') ELSE next_delivery_at END
      WHERE id=$1`, [matchId,ball.seq,ball.matchCycle,ball.innings,JSON.stringify(change.state),
      change.nextPrediction ? JSON.stringify(change.nextPrediction) : null,source === 'scheduled',intervalMs]);
    await enqueueEvent(client, 'ball/'+matchId+'/'+ball.seq, event);
    if (change.overComplete) await settleOver(client, matchId, ball.matchCycle, ball.innings, ball.overNumber, change.inningsComplete);
    if (change.overComplete || ball.matchCycle !== match.match_cycle) {
      const board = await leaderboard(client, matchId, ball.matchCycle);
      await enqueueEvent(client, 'board/'+matchId+'/'+ball.seq, { type:'leaderboard',matchId,matchCycle:ball.matchCycle,throughSeq:ball.seq,leaderboard:board });
    }
    return event;
  });
}

export function startScheduler(pool: Pool, intervalMs: number, wake: () => void) {
  let busy = false;
  const poll = async () => {
    if (busy) return;
    busy = true;
    try {
      const due = await pool.query<{ id: string }>("SELECT id FROM matches WHERE status='live' AND next_delivery_at<=clock_timestamp()");
      for (const row of due.rows) if (await appendBall(pool,row.id,'scheduled',intervalMs)) wake();
    } catch (error) { console.error('scheduler_failed', error instanceof Error ? error.name : 'Unknown'); }
    finally { busy = false; }
  };
  const timer = setInterval(() => { void poll(); }, 100);
  void poll();
  return () => clearInterval(timer);
}
