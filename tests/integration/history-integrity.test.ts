import { expect, it } from 'vitest';
import { reconcileMatchState } from '@krikbuzz/db';
import { appendBall } from '../../apps/server/src/matches/append.js';
import { HistoryIntegrityError, readBalls, readBallsPage } from '../../apps/server/src/matches/read.js';
import { withMatchFixture } from './match-fixture.js';

it('HTTP-2 DB-1 BUG-12 reads 257 contiguous deliveries across the 256/257 boundary and pages backwards', async () => {
  await withMatchFixture(async (pool, matchId) => {
    for (let i = 0; i < 257; i++) {
      await appendBall(pool, matchId, 'manual', 2000);
    }

    const balls = await readBalls(pool, matchId, 0);
    expect(balls).toHaveLength(257);
    expect(balls.map((ball) => ball.seq)).toEqual(Array.from({ length: 257 }, (_, i) => i + 1));

    const firstPage = await readBallsPage(pool, matchId, undefined, 50);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.balls).toHaveLength(50);
    expect(firstPage.balls[0]?.seq).toBe(208);
    expect(firstPage.balls[49]?.seq).toBe(257);
    expect(firstPage.nextBefore).toBe(208);

    const healthy = await reconcileMatchState(pool, matchId);
    expect(healthy.ok).toBe(true);
    expect(healthy.lastSeq).toBe(257);
    expect(healthy.maxSeq).toBe(257);
    expect(healthy.totalBalls).toBe(257);
  });
}, 30_000);

it('HTTP-2 DB-1 BUG-12 fails with HistoryIntegrityError and flags reconcileMatchState when a middle row is deleted', async () => {
  await withMatchFixture(async (pool, matchId) => {
    for (let i = 0; i < 10; i++) {
      await appendBall(pool, matchId, 'manual', 2000);
    }

    await pool.query('DELETE FROM outbox WHERE match_id=$1 AND related_seq=5', [matchId]);
    await pool.query('DELETE FROM jobs WHERE match_id=$1 AND through_seq=5', [matchId]);
    await pool.query('DELETE FROM balls WHERE match_id=$1 AND seq=5', [matchId]);

    await expect(readBalls(pool, matchId, 0)).rejects.toThrow(HistoryIntegrityError);

    const report = await reconcileMatchState(pool, matchId);
    expect(report.ok).toBe(false);
    expect(report.totalBalls).toBe(9);
    expect(report.lastSeq).toBe(10);
    expect(report.issues.some((issue) => issue.includes('discontinuity'))).toBe(true);
  });
}, 20_000);
