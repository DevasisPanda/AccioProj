import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { createPool, lockMatch, withTransaction, type Pool } from '@krikbuzz/db';
import { appendBall } from '../../apps/server/src/matches/append.js';
import { leaderboard, predictionHistory, settleOver, submitPrediction } from '../../apps/server/src/predictions/index.js';
import { isolatedDatabase, withMatchFixture } from './match-fixture.js';

async function waitForRowLock(observer: Pool, name: string) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const waiter = await observer.query(
      "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'", [name],
    );
    if (waiter.rowCount) return;
    await delay(20);
  }
  throw new Error('Expected fixture writer never waited on PostgreSQL lock');
}

it.each(['prediction', 'delivery'] as const)('PRED-1 F3 commits a first-wide race with %s holding the first queue position', async (first) => {
  await withMatchFixture(async (observer, matchId, addFan) => {
    const fan = await addFan();
    const taggedConnection = (name: string) => {
      const url = new URL(isolatedDatabase());
      url.searchParams.set('application_name', name);
      return createPool(url.href);
    };
    const predictionName = `fixture-predict-${randomUUID()}`;
    const deliveryName = `fixture-delivery-${randomUUID()}`;
    const predictionPool = taggedConnection(predictionName);
    const deliveryPool = taggedConnection(deliveryName);
    const slot = { innings: 1, over: 1, bucket: '0-5' };
    const rng = vi.spyOn(Math, 'random').mockReturnValue(0.9);
    try {
      let prediction: PromiseSettledResult<Awaited<ReturnType<typeof submitPrediction>>>[] = [];
      let delivery: PromiseSettledResult<Awaited<ReturnType<typeof appendBall>>>[] = [];
      let waitPrediction: Promise<typeof prediction> | undefined;
      let waitDelivery: Promise<typeof delivery> | undefined;
      const queuePrediction = async () => {
        waitPrediction = Promise.allSettled([submitPrediction(predictionPool, matchId, fan, slot)]);
        await waitForRowLock(observer, predictionName);
      };
      const queueDelivery = async () => {
        waitDelivery = Promise.allSettled([appendBall(deliveryPool, matchId, 'manual', 2000)]);
        await waitForRowLock(observer, deliveryName);
      };
      try {
        await withTransaction(observer, async (gate) => {
          await lockMatch(gate, matchId);
          if (first === 'prediction') { await queuePrediction(); await queueDelivery(); }
          else { await queueDelivery(); await queuePrediction(); }
        });
      } finally {
        prediction = (await waitPrediction) ?? [];
        delivery = (await waitDelivery) ?? [];
      }
      expect(delivery).toMatchObject([{ status: 'fulfilled', value: {
        seq: 1, ball: { isLegal: false, extrasType: 'wide', totalRuns: 1 }, scoreboard: { runs: 1, overs: '0.0' },
      } }]);
      if (first === 'prediction') {
        expect(prediction).toMatchObject([{ status: 'fulfilled', value: { status: 'pending', innings: 1, over: 1 } }]);
        expect(await predictionHistory(observer, matchId, fan.id)).toHaveLength(1);
      } else {
        expect(prediction).toMatchObject([{ status: 'rejected', reason: { status: 409, message: 'Predictions for this over are locked' } }]);
        expect(await predictionHistory(observer, matchId, fan.id)).toEqual([]);
      }
      await expect(submitPrediction(predictionPool, matchId, fan, slot)).rejects.toMatchObject({
        status: 409, message: 'Predictions for this over are locked',
      });
    } finally {
      rng.mockRestore();
      await Promise.all([predictionPool.end(), deliveryPool.end()]);
    }
  });
}, 15_000);

it('PRED-2 PRED-3 grades a partial chase on the winning wide, voids the unreachable pick and resets the board', async () => {
  await withMatchFixture(async (pool, matchId, addFan) => {
    const [exact, adjacent, missed] = await Promise.all([addFan(), addFan(), addFan()]);
    // Two overs of dots give the chasing team a target of one. A wide wins without a legal ball.
    const rng = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      for (let i = 0; i < 12; i++) await appendBall(pool, matchId, 'manual', 2000);
      const { rows } = await pool.query('SELECT next_prediction FROM matches WHERE id=$1', [matchId]);
      expect(rows[0].next_prediction).toEqual({ matchCycle: 1, innings: 2, over: 1 });
      for (const [fan, bucket] of [[exact, '0-5'], [adjacent, '6-10'], [missed, '11+']] as const) {
        await submitPrediction(pool, matchId, fan, { innings: 2, over: 1, bucket });
      }
      // Move to 0.1 so a later-over pick can be accepted before the chase ends.
      expect(await appendBall(pool, matchId, 'manual', 2000)).toMatchObject({
        seq: 13, scoreboard: { target: 1, runs: 0, overs: '0.1', inningsComplete: false },
      });
      const future = await submitPrediction(pool, matchId, exact, { innings: 2, over: 2, bucket: '0-5' });
      rng.mockReturnValue(0.9);
      expect(await appendBall(pool, matchId, 'manual', 2000)).toMatchObject({
        seq: 14, ball: { isLegal: false, extrasType: 'wide' }, scoreboard: {
          innings: 2, runs: 1, target: 1, overs: '0.1', inningsComplete: true, cycleComplete: true,
        },
      });
      const exactHistory = await predictionHistory(pool, matchId, exact.id);
      expect(exactHistory).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: 'scored', over: 1, pointsAwarded: 10 }),
        expect.objectContaining({ id: future.id, status: 'void', pointsAwarded: null, scoredAt: null }),
      ]));
      expect(await predictionHistory(pool, matchId, adjacent.id)).toMatchObject([{ status: 'scored', pointsAwarded: 3 }]);
      expect(await predictionHistory(pool, matchId, missed.id)).toMatchObject([{ status: 'scored', pointsAwarded: 0 }]);
      expect((await leaderboard(pool, matchId)).map(({ userId, points, predictionsCount }) =>
        [userId, points, predictionsCount])).toEqual([[exact.id, 10, 1], [adjacent.id, 3, 1], [missed.id, 0, 1]]);
      await withTransaction(pool, (client) => settleOver(client, matchId, 1, 2, 1, true));
      expect(await predictionHistory(pool, matchId, exact.id)).toEqual(exactHistory);
      expect(await appendBall(pool, matchId, 'manual', 2000)).toMatchObject({ seq: 15, ball: { matchCycle: 2, innings: 1 } });
      expect(await leaderboard(pool, matchId)).toEqual([]);
      expect(await predictionHistory(pool, matchId, exact.id)).toEqual(exactHistory);
      const board = await pool.query<{ payload: unknown }>(
        "SELECT payload FROM outbox WHERE match_id=$1 AND kind='leaderboard' AND related_seq=15", [matchId],
      );
      expect(board.rows).toEqual([{ payload: { type: 'leaderboard', matchId, matchCycle: 2, throughSeq: 15, leaderboard: [] } }]);
    } finally { rng.mockRestore(); }
  });
}, 15_000);

it('PRED-1 allows concurrent fan predictions in parallel via FOR SHARE without blocking each other', async () => {
  await withMatchFixture(async (observer, matchId, addFan) => {
    const [fanA, fanB] = await Promise.all([addFan(), addFan()]);
    await withTransaction(observer, async (holder) => {
      // Simulate another fan transaction holding FOR SHARE on the match row.
      await holder.query('SELECT next_prediction FROM matches WHERE id=$1 FOR SHARE', [matchId]);
      const results = await Promise.all([
        submitPrediction(observer, matchId, fanA, { innings: 1, over: 1, bucket: '0-5' }),
        submitPrediction(observer, matchId, fanB, { innings: 1, over: 1, bucket: '6-10' }),
      ]);
      expect(results.map((r) => r.status)).toEqual(['pending', 'pending']);
    });
  });
}, 15_000);
