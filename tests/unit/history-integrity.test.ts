import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import {
  HistoryIntegrityError,
  readBalls,
  readBallsPage,
  streamBalls,
  type BallRow,
} from '../../apps/server/src/matches/read.js';

function makeBallRow(seq: number): BallRow {
  const overNumber = Math.floor((seq - 1) / 6) + 1;
  const ballInOver = ((seq - 1) % 6) + 1;
  return {
    id: `ball-${seq}`,
    match_id: 'demo',
    seq: String(seq),
    match_cycle: 1,
    innings: 1,
    over_number: overNumber,
    ball_in_over: ballInOver,
    is_legal: true,
    striker_name: 'Batter A',
    non_striker_name: 'Batter B',
    bowler_name: 'Bowler C',
    runs_off_bat: 1,
    extras_runs: 0,
    extras_type: 'none',
    total_runs: 1,
    is_wicket: false,
    wicket_type: null,
    dismissed_batter: null,
    commentary: null,
    created_at: new Date(1_700_000_000_000 + seq * 1000),
    server_timestamp: String(1_700_000_000_000 + seq * 1000),
    score_after: {
      matchCycle: 1,
      innings: 1,
      throughSeq: seq,
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      runs: seq,
      wickets: 0,
      legalBalls: seq,
      overs: `${Math.floor(seq / 6)}.${seq % 6}`,
      crr: 6,
      target: null,
      requiredRate: null,
      inningsComplete: false,
      cycleComplete: false,
      batters: [],
      bowlers: [],
    },
    slot_after: { matchCycle: 1, innings: 1, over: overNumber + 1 },
  };
}

function makePool(lastSeq: number, rows: BallRow[], pageHandler?: (since: number, limit: number) => BallRow[]): Pool {
  const query = vi.fn(async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM matches WHERE id=$1')) {
      return {
        rowCount: 1,
        rows: [{
          id: 'demo',
          title: 'Demo',
          team_a: 'India',
          team_b: 'Australia',
          status: 'live',
          match_cycle: 1,
          current_innings: 1,
          overs_limit: 50,
          last_seq: String(lastSeq),
          score_state: null,
          next_prediction: null,
          roster_version: 1,
          next_delivery_at: new Date(),
        }],
      };
    }
    if (sql.includes('ORDER BY seq DESC LIMIT')) {
      const upper = Number(params[1]);
      const limit = Number(params[2]);
      const filtered = rows
        .filter((row) => Number(row.seq) < upper)
        .sort((a, b) => Number(b.seq) - Number(a.seq))
        .slice(0, limit);
      return { rowCount: filtered.length, rows: filtered };
    }
    if (sql.includes('FROM balls WHERE match_id=$1 AND seq>$2')) {
      const since = Number(params[1]);
      const through = Number(params[2]);
      const limit = Number(params[3]);
      if (pageHandler) {
        const custom = pageHandler(since, limit);
        return { rowCount: custom.length, rows: custom };
      }
      const filtered = rows
        .filter((row) => Number(row.seq) > since && Number(row.seq) <= through)
        .slice(0, limit);
      return { rowCount: filtered.length, rows: filtered };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  return { query } as unknown as Pool;
}

class MockResponse extends EventEmitter {
  statusCode = 200;
  headers = new Map<string, string>();
  headersSent = false;
  destroyed = false;
  writableEnded = false;
  writableFinished = false;
  chunks: string[] = [];
  destroyError: Error | undefined;
  backpressureEvery = 0;
  private writes = 0;

  setHeader(name: string, value: string) {
    this.headers.set(name.toLowerCase(), value);
  }
  write(chunk: string) {
    this.headersSent = true;
    this.chunks.push(chunk);
    this.writes += 1;
    if (this.backpressureEvery > 0 && this.writes % this.backpressureEvery === 0) {
      queueMicrotask(() => this.emit('drain'));
      return false;
    }
    return true;
  }
  end(chunk?: string) {
    this.headersSent = true;
    if (chunk) this.chunks.push(chunk);
    this.writableEnded = true;
    this.writableFinished = true;
    this.emit('finish');
    this.emit('close');
  }
  destroy(error?: Error) {
    this.destroyed = true;
    this.destroyError = error;
    this.emit('close');
  }
  body() {
    return this.chunks.join('');
  }
}

describe('HTTP-2 DB-1 BUG-12 readBalls and streamBalls contiguity', () => {
  it('reads contiguous 257 deliveries cleanly across the 256/257 page boundary', async () => {
    const rows = Array.from({ length: 257 }, (_, i) => makeBallRow(i + 1));
    const balls = await readBalls(makePool(257, rows), 'demo', 0);
    expect(balls).toHaveLength(257);
    expect(balls[0]?.seq).toBe(1);
    expect(balls[255]?.seq).toBe(256);
    expect(balls[256]?.seq).toBe(257);
  });

  it('rejects a gap inside a single page', async () => {
    const rows = [makeBallRow(1), makeBallRow(2), makeBallRow(4)];
    await expect(readBalls(makePool(4, rows), 'demo', 0)).rejects.toThrow(HistoryIntegrityError);
  });

  it('rejects a cross-page discontinuity (256 followed by 258)', async () => {
    const rows = Array.from({ length: 258 }, (_, i) => makeBallRow(i + 1)).filter((r) => Number(r.seq) !== 257);
    await expect(readBalls(makePool(258, rows), 'demo', 0)).rejects.toThrow(HistoryIntegrityError);
  });

  it('rejects a duplicate sequence across page boundary (256 repeated on page 2)', async () => {
    const rows = Array.from({ length: 256 }, (_, i) => makeBallRow(i + 1));
    const pool = makePool(257, rows, (since) => {
      if (since === 0) return rows;
      return [makeBallRow(256), makeBallRow(257)];
    });
    await expect(readBalls(pool, 'demo', 0)).rejects.toThrow(HistoryIntegrityError);
  });

  it('rejects a missing tail when last_seq exceeds stored rows', async () => {
    const rows = Array.from({ length: 256 }, (_, i) => makeBallRow(i + 1));
    await expect(readBalls(makePool(257, rows), 'demo', 0)).rejects.toThrow(HistoryIntegrityError);
  });

  it('streams 257 contiguous deliveries as valid JSON while respecting backpressure', async () => {
    const rows = Array.from({ length: 257 }, (_, i) => makeBallRow(i + 1));
    const req = { destroyed: false } as IncomingMessage;
    const res = new MockResponse();
    res.backpressureEvery = 50;

    await streamBalls(makePool(257, rows), req, res as unknown as ServerResponse, 'demo', 0);

    expect(res.destroyed).toBe(false);
    expect(res.headers.get('content-type')).toContain('application/json');
    const parsed = JSON.parse(res.body()) as { balls: Array<{ seq: number }> };
    expect(parsed.balls).toHaveLength(257);
    expect(parsed.balls[0]?.seq).toBe(1);
    expect(parsed.balls[256]?.seq).toBe(257);
  });

  it('throws HistoryIntegrityError before headers flush on page 1 corruption', async () => {
    const rows = [makeBallRow(1), makeBallRow(3)];
    const req = { destroyed: false } as IncomingMessage;
    const res = new MockResponse();

    await expect(
      streamBalls(makePool(3, rows), req, res as unknown as ServerResponse, 'demo', 0),
    ).rejects.toThrow(HistoryIntegrityError);
    expect(res.headersSent).toBe(false);
  });

  it('destroys the stream on page 2 corruption so truncated JSON is never finalized', async () => {
    const rows = Array.from({ length: 256 }, (_, i) => makeBallRow(i + 1));
    const req = { destroyed: false } as IncomingMessage;
    const res = new MockResponse();

    await streamBalls(makePool(257, rows), req, res as unknown as ServerResponse, 'demo', 0);

    expect(res.headersSent).toBe(true);
    expect(res.destroyed).toBe(true);
    expect(res.writableEnded).toBe(false);
    expect(res.destroyError).toBeInstanceOf(HistoryIntegrityError);
  });

  it('returns ascending keyset pages from readBallsPage and detects holes', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => makeBallRow(i + 1));
    const latest = await readBallsPage(makePool(10, rows), 'demo', undefined, 4);
    expect(latest.balls.map((b) => b.seq)).toEqual([7, 8, 9, 10]);
    expect(latest.hasMore).toBe(true);
    expect(latest.nextBefore).toBe(7);

    const older = await readBallsPage(makePool(10, rows), 'demo', latest.nextBefore!, 4);
    expect(older.balls.map((b) => b.seq)).toEqual([3, 4, 5, 6]);
    expect(older.hasMore).toBe(true);
    expect(older.nextBefore).toBe(3);

    const earliest = await readBallsPage(makePool(10, rows), 'demo', older.nextBefore!, 4);
    expect(earliest.balls.map((b) => b.seq)).toEqual([1, 2]);
    expect(earliest.hasMore).toBe(false);
    expect(earliest.nextBefore).toBeNull();

    const broken = rows.filter((r) => Number(r.seq) !== 9);
    await expect(readBallsPage(makePool(10, broken), 'demo', undefined, 4)).rejects.toThrow(HistoryIntegrityError);
  });
});
