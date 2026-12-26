import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import type { MatchEvent } from '@krikbuzz/contracts';

export interface RelayMetrics {
  lastRunAt: string | null;
  lastErrorAt: string | null;
  lastPublishErrorAt: string | null;
  lastDispatchLagMs: number | null;
}

export async function enqueueEvent(client: PoolClient, key: string, event: MatchEvent) {
  const relatedSeq = 'seq' in event ? event.seq : 'throughSeq' in event ? event.throughSeq : event.type === 'innings_summary' ? event.summary.throughSeq : null;
  await client.query(
    'INSERT INTO outbox (event_key,match_id,kind,related_seq,payload) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(event_key) DO NOTHING',
    [key, event.matchId, event.type, relatedSeq, JSON.stringify(event)],
  );
}

export type WakeRelay = () => void;

export function beginRelay(
  pool: Pool,
  deliver: (event: MatchEvent) => void,
  publish: ((event: MatchEvent) => Promise<unknown>) | null,
) {
  let busy = false;
  let closed = false;
  let lastRunAt: number | null = null;
  let lastErrorAt: number | null = null;
  let lastPublishErrorAt: number | null = null;
  let lastDispatchLagMs: number | null = null;

  const run = async () => {
    if (busy || closed) return;
    busy = true;
    lastRunAt = Date.now();
    try {
      const lease = randomUUID();
      // Limit the transaction to claiming and marking work; no lock is held during network publication.
      const claimed = await pool.query<{ id: string; event_key: string; payload: MatchEvent; created_at: Date }>(`
        UPDATE outbox SET lease_until=clock_timestamp()+interval '15 seconds', lease_owner=$1, attempts=attempts+1
        WHERE id IN (SELECT id FROM outbox WHERE dispatched_at IS NULL AND available_at<=clock_timestamp()
          AND (lease_until IS NULL OR lease_until<clock_timestamp())
          ORDER BY created_at,id LIMIT 64 FOR UPDATE SKIP LOCKED)
        RETURNING id,event_key,payload,created_at`, [lease]);
      const rows = claimed.rows.sort((a, b) => {
        const aSeq = a.payload.type === 'ball' ? a.payload.seq : Number.MAX_SAFE_INTEGER;
        const bSeq = b.payload.type === 'ball' ? b.payload.seq : Number.MAX_SAFE_INTEGER;
        return aSeq - bSeq;
      });
      for (const row of rows) {
        const event = row.payload;
        deliver(event);
        let published = true;
        if (publish) {
          try {
            await Promise.race([
              publish(event),
              new Promise((_, reject) => setTimeout(() => reject(new Error('Redis deadline')), 150)),
            ]);
          } catch {
            published = false;
            lastPublishErrorAt = Date.now();
          }
        }
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          if (event.type === 'ball') {
            const params = [event.matchId, event.ball.matchCycle, event.ball.innings, event.seq];
            await client.query(`INSERT INTO jobs(job_key,kind,match_id,match_cycle,innings,through_seq,state)
              VALUES ($1,'commentary',$2,$3,$4,$5,'pending') ON CONFLICT(job_key) DO NOTHING`, ['commentary/' + event.matchId + '/' + event.seq, ...params]);
            if (event.scoreboard.inningsComplete) await client.query(`INSERT INTO jobs(job_key,kind,match_id,match_cycle,innings,through_seq,state)
              VALUES ($1,'summary',$2,$3,$4,$5,'pending') ON CONFLICT(job_key) DO NOTHING`, ['summary/' + event.matchId + '/' + event.ball.matchCycle + '/' + event.ball.innings, ...params]);
            if (event.ball.isWicket) await client.query(`INSERT INTO jobs(job_key,kind,match_id,match_cycle,innings,through_seq,state)
              VALUES ($1,'push',$2,$3,$4,$5,'pending') ON CONFLICT(job_key) DO NOTHING`, ['push/' + event.matchId + '/' + event.seq, ...params]);
          }
          if (published) {
            await client.query('UPDATE outbox SET dispatched_at=clock_timestamp(),lease_until=NULL,lease_owner=NULL WHERE id=$1 AND lease_owner=$2', [row.id, lease]);
            lastDispatchLagMs = Math.max(0, Date.now() - row.created_at.getTime());
          } else {
            await client.query("UPDATE outbox SET available_at=clock_timestamp()+interval '2 seconds',lease_until=NULL,lease_owner=NULL WHERE id=$1 AND lease_owner=$2", [row.id, lease]);
          }
          await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
      }
    } catch (error) {
      lastErrorAt = Date.now();
      console.error('relay_failed', error instanceof Error ? error.name : 'Unknown');
    } finally { busy = false; }
  };

  const timer = setInterval(() => { void run(); }, 50);
  return {
    wake: () => { void run(); },
    close: () => { closed = true; clearInterval(timer); },
    getMetrics: (): RelayMetrics => ({
      lastRunAt: lastRunAt ? new Date(lastRunAt).toISOString() : null,
      lastErrorAt: lastErrorAt ? new Date(lastErrorAt).toISOString() : null,
      lastPublishErrorAt: lastPublishErrorAt ? new Date(lastPublishErrorAt).toISOString() : null,
      lastDispatchLagMs,
    }),
  };
}
