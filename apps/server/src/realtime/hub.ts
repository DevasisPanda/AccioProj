import { WebSocketServer, WebSocket } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import type { Pool } from 'pg';
import { parseSince, type MatchEvent, type Summary } from '@krikbuzz/contracts';
import { getMatch, readEvents, sequence } from '../matches/read.js';
import { leaderboard } from '../predictions/index.js';
import { readChat } from '../chat/index.js';

type Event = MatchEvent;

export interface HubMetrics {
  activeClients: number;
  roomCount: number;
  totalDroppedSlow: number;
  lastReconcileAt: string | null;
  eventLoopLagMs: number;
}

interface Peer {
  socket: WebSocket;
  matchId: string;
  cursor: number;
  pending: Map<string, Event>;
  state: 'replay' | 'live' | 'closed';
  alive: boolean;
  busy: boolean;
}

function key(event: Event): string {
  switch (event.type) {
    case 'ball': case 'commentary': return event.type + ':' + event.seq;
    case 'chat': return 'chat:' + event.message.id;
    case 'leaderboard': return 'leaderboard:' + event.matchCycle + ':' + event.throughSeq;
    case 'innings_summary': return 'summary:' + event.matchCycle + ':' + event.innings;
    case 'synced': return 'synced';
  }
}

function eventFence(event: Event): number {
  if (event.type === 'ball' || event.type === 'commentary') return event.seq;
  if (event.type === 'leaderboard' || event.type === 'synced') return event.throughSeq;
  if (event.type === 'innings_summary') return event.summary.throughSeq;
  return 0;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const SAFE_INSTANCE_HEADER = /^[A-Za-z0-9._-]{1,64}$/;

export interface RoomHubInstanceOptions {
  instanceId: string;
  exposeInstanceId: boolean;
}

export class RoomHub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  private rooms = new Map<string, Set<Peer>>();
  private heartbeat: NodeJS.Timeout;
  private repair: NodeJS.Timeout;
  private repairing = false;
  private pendingSideRecovery = false;
  private seen = new Map<string, number>();
  private totalDroppedSlow = 0;
  private lastReconcileAt: number | null = null;
  private eventLoopHistogram: IntervalHistogram;

  constructor(
    private server: Server,
    private pool: Pool,
    private origin: string,
    private allowLocal = false,
    heartbeatMs = 20_000,
    instanceOptions?: RoomHubInstanceOptions,
  ) {
    if (instanceOptions?.exposeInstanceId) {
      if (!SAFE_INSTANCE_HEADER.test(instanceOptions.instanceId)) {
        throw new Error('Invalid INSTANCE_ID for X-Krikbuzz-Instance header');
      }
      const instanceId = instanceOptions.instanceId;
      this.wss.on('headers', (headers) => {
        headers.push(`X-Krikbuzz-Instance: ${instanceId}`);
      });
    }
    this.eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
    this.eventLoopHistogram.enable();
    server.on('upgrade', this.upgrade);
    this.heartbeat = setInterval(() => {
      for (const room of this.rooms.values()) for (const peer of room) {
        if (!peer.alive) peer.socket.terminate();
        else { peer.alive = false; peer.socket.ping(); }
      }
    }, heartbeatMs);
    this.repair = setInterval(() => { void this.reconcile(false); }, 250);
  }

  private upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', this.origin);
    const browserOrigin = req.headers.origin;
    const localOrigin = browserOrigin && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(browserOrigin);
    if (url.pathname !== '/ws' || (browserOrigin && browserOrigin !== this.origin && !(this.allowLocal && localOrigin))) {
      socket.destroy(); return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => { void this.join(ws, url); });
  };

  private remove(peer: Peer) {
    peer.state = 'closed'; peer.pending.clear();
    const room = this.rooms.get(peer.matchId);
    room?.delete(peer);
    if (!room?.size) this.rooms.delete(peer.matchId);
  }

  private async join(socket: WebSocket, url: URL) {
    socket.on('error', () => socket.terminate());
    const matchId = url.searchParams.get('matchId');
    let since: number;
    try {
      if (!matchId || url.searchParams.getAll('since').length > 1 || url.searchParams.getAll('matchId').length > 1) throw new Error('Invalid parameters');
      since = parseSince(url.searchParams.get('since') ?? undefined);
    } catch { socket.close(1008, 'Invalid match or cursor'); return; }
    const peer: Peer = { socket, matchId, cursor: since, pending: new Map(), state: 'replay', alive: true, busy: true };
    if (!this.rooms.has(matchId)) this.rooms.set(matchId, new Set());
    this.rooms.get(matchId)!.add(peer);
    socket.on('close', () => this.remove(peer));
    socket.on('pong', () => { peer.alive = true; });
    socket.on('message', () => socket.close(1008, 'Read-only socket'));
    try {
      const head = sequence((await getMatch(this.pool, matchId)).last_seq);
      if (since > head) { socket.close(1008, 'Cursor ahead of match'); return; }
      await this.replayThrough(peer, head);
      await this.drain(peer);
    } catch (error) {
      socket.close(typeof error === 'object' && error && 'status' in error && error.status === 404 ? 1008 : 1013, 'Unable to synchronize');
    } finally { peer.busy = false; }
  }

  private send(peer: Peer, data: string) {
    if (peer.state === 'closed' || peer.socket.readyState !== WebSocket.OPEN) return false;
    if (peer.socket.bufferedAmount > 1024 * 1024) {
      this.totalDroppedSlow += 1;
      peer.socket.close(1013, 'Slow connection');
      return false;
    }
    peer.socket.send(data, (error) => { if (error) peer.socket.terminate(); });
    return true;
  }

  private async replayThrough(peer: Peer, through: number) {
    while (peer.cursor < through && peer.state !== 'closed') {
      const page = await readEvents(this.pool, peer.matchId, peer.cursor, through);
      if (!page.length) throw new Error('Replay gap');
      for (const event of page) {
        const deadline = Date.now() + 10_000;
        while (peer.socket.bufferedAmount > 512 * 1024 && peer.socket.readyState === WebSocket.OPEN) {
          if (Date.now() >= deadline) {
            this.totalDroppedSlow += 1;
            throw new Error('Slow replay');
          }
          await delay(20);
        }
        if (event.seq !== peer.cursor + 1) throw new Error('Replay order');
        if (!this.send(peer, JSON.stringify(event))) return;
        peer.cursor = event.seq;
      }
    }
  }

  private async drain(peer: Peer) {
    while (peer.state !== 'closed') {
      if (!peer.pending.size) {
        this.send(peer, JSON.stringify({ type: 'synced', matchId: peer.matchId, throughSeq: peer.cursor }));
        peer.state = 'live'; peer.busy = false; return;
      }
      const batch = [...peer.pending.values()];
      peer.pending.clear();
      const through = Math.max(peer.cursor, ...batch.map(eventFence));
      if (through > peer.cursor) await this.replayThrough(peer, through);
      for (const event of batch) if (event.type !== 'ball') this.send(peer, JSON.stringify(event));
    }
  }

  private queue(peer: Peer, event: Event) {
    peer.pending.set(key(event), event);
    if (peer.pending.size > 512) {
      this.totalDroppedSlow += 1;
      peer.socket.close(1013, 'Replay backlog');
    }
  }

  broadcast(event: Event) {
    const room = this.rooms.get(event.matchId);
    if (!room) return;
    if (event.type !== 'ball') {
      const eventKey = event.matchId + ':' + key(event);
      if (this.seen.has(eventKey)) return;
      this.seen.set(eventKey, Date.now());
      if (this.seen.size > 10_000) this.seen.delete(this.seen.keys().next().value!);
    }
    const serialized = JSON.stringify(event);
    for (const peer of room) {
      if (peer.state === 'closed') continue;
      if (event.type === 'ball' && event.seq <= peer.cursor) continue;
      if (peer.state === 'replay' || peer.busy) { this.queue(peer, event); continue; }
      if ((event.type === 'ball' && event.seq > peer.cursor + 1) ||
          (event.type !== 'ball' && eventFence(event) > peer.cursor)) {
        peer.state = 'replay'; peer.busy = true; this.queue(peer, event);
        void this.drain(peer).catch(() => peer.socket.close(1013, 'Gap recovery failed')).finally(() => { peer.busy = false; });
        continue;
      }
      if (this.send(peer, serialized) && event.type === 'ball') peer.cursor = event.seq;
    }
  }

  /**
   * Called after Redis subscriber reconnects following an outage. Immediately replays
   * missing balls and refreshes non-ball side events (commentary, leaderboard,
   * innings summaries, chat) from PostgreSQL so connected peers recover even without a later ball.
   */
  async onSubscriberRecovered(): Promise<void> {
    if (this.repairing) {
      this.pendingSideRecovery = true;
      return;
    }
    await this.reconcile(true);
  }

  private async reconcileSideEvents(matchId: string, matchCycle: number, head: number): Promise<void> {
    const commentary = await this.pool.query<{ seq: string; commentary: string }>(
      `SELECT seq, commentary FROM balls
       WHERE match_id=$1 AND seq<=$2 AND commentary IS NOT NULL
       ORDER BY seq DESC LIMIT 250`,
      [matchId, head],
    );
    for (const row of commentary.rows.reverse()) {
      this.broadcast({
        type: 'commentary',
        matchId,
        seq: sequence(row.seq),
        commentary: row.commentary,
      });
    }

    const board = await leaderboard(this.pool, matchId, matchCycle);
    this.broadcast({
      type: 'leaderboard',
      matchId,
      matchCycle,
      throughSeq: head,
      leaderboard: board,
    });

    const summaries = await this.pool.query<{
      match_id: string;
      match_cycle: number;
      innings: 1 | 2;
      through_seq: string;
      summary_text: string;
      highlights_json: string[];
      created_at: Date;
    }>(
      'SELECT * FROM innings_summaries WHERE match_id=$1 AND match_cycle=$2 ORDER BY innings',
      [matchId, matchCycle],
    );
    for (const row of summaries.rows) {
      const summary: Summary = {
        matchId: row.match_id,
        matchCycle: row.match_cycle,
        innings: row.innings,
        throughSeq: sequence(row.through_seq),
        summaryText: row.summary_text,
        highlights: row.highlights_json,
        createdAt: row.created_at.toISOString(),
      };
      this.broadcast({
        type: 'innings_summary',
        matchId,
        matchCycle: row.match_cycle,
        innings: row.innings,
        summary,
      });
    }

    const messages = await readChat(this.pool, matchId, 50);
    for (const message of messages) {
      this.broadcast({ type: 'chat', matchId, message });
    }
  }

  private async reconcile(includeSideEvents = false): Promise<void> {
    if (this.repairing) {
      if (includeSideEvents) this.pendingSideRecovery = true;
      return;
    }
    this.repairing = true;
    try {
      for (const [matchId, room] of this.rooms) {
        const peers = [...room].filter((peer) => peer.state === 'live' && !peer.busy);
        if (!peers.length) continue;
        let cursor = Math.min(...peers.map((peer) => peer.cursor));
        const match = await getMatch(this.pool, matchId);
        const through = sequence(match.last_seq);
        while (cursor < through) {
          const events = await readEvents(this.pool, matchId, cursor, through);
          if (!events.length) break;
          for (const event of events) this.broadcast(event);
          cursor = events[events.length - 1]!.seq;
        }
        if (includeSideEvents) {
          await this.reconcileSideEvents(matchId, match.match_cycle, through);
        }
      }
      this.lastReconcileAt = Date.now();
    } catch {
      /* A later poll repairs transient read failures. */
    } finally {
      this.repairing = false;
      if (this.pendingSideRecovery) {
        this.pendingSideRecovery = false;
        void this.reconcile(true);
      }
    }
  }

  getMetrics(): HubMetrics {
    let activeClients = 0;
    for (const room of this.rooms.values()) activeClients += room.size;
    const meanNs = this.eventLoopHistogram.mean;
    const lagMs = Number.isFinite(meanNs) && meanNs > 0 ? Math.round((meanNs / 1e6) * 100) / 100 : 0;
    return {
      activeClients,
      roomCount: this.rooms.size,
      totalDroppedSlow: this.totalDroppedSlow,
      lastReconcileAt: this.lastReconcileAt ? new Date(this.lastReconcileAt).toISOString() : null,
      eventLoopLagMs: lagMs,
    };
  }

  close() {
    clearInterval(this.heartbeat);
    clearInterval(this.repair);
    this.eventLoopHistogram.disable();
    this.server.off('upgrade', this.upgrade);
    for (const room of this.rooms.values()) for (const peer of room) peer.socket.close(1012, 'Restarting');
    this.wss.close();
  }
}
