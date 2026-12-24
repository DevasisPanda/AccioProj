import { WebSocketServer, WebSocket } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Pool } from 'pg';
import { parseSince, type MatchEvent } from '@krikbuzz/contracts';
import { getMatch, readEvents, sequence } from '../matches/read.js';

type Event = MatchEvent;
interface Peer {
  socket: WebSocket; matchId: string; cursor: number; pending: Map<string, Event>;
  state: 'replay' | 'live' | 'closed'; alive: boolean; busy: boolean;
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
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class RoomHub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  private rooms = new Map<string, Set<Peer>>();
  private heartbeat: NodeJS.Timeout;
  private repair: NodeJS.Timeout;
  private repairing = false;
  private seen = new Map<string, number>();
  constructor(private server: Server, private pool: Pool, private origin: string, private allowLocal = false, heartbeatMs = 20_000) {
    server.on('upgrade', this.upgrade);
    this.heartbeat = setInterval(() => {
      for (const room of this.rooms.values()) for (const peer of room) {
        if (!peer.alive) peer.socket.terminate();
        else { peer.alive = false; peer.socket.ping(); }
      }
    }, heartbeatMs);
    this.repair = setInterval(() => { void this.reconcile(); }, 250);
  }
  private upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', this.origin);
    const browserOrigin = req.headers.origin;
    const localOrigin = browserOrigin && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(browserOrigin);
    if (url.pathname !== '/ws' || (browserOrigin && browserOrigin !== this.origin && !(this.allowLocal && localOrigin))) {
      socket.destroy(); return;
    }
    this.wss.handleUpgrade(req, socket, head, ws => { void this.join(ws, url); });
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
    if (peer.socket.bufferedAmount > 1024 * 1024) { peer.socket.close(1013, 'Slow connection'); return false; }
    peer.socket.send(data, error => { if (error) peer.socket.terminate(); });
    return true;
  }
  private async replayThrough(peer: Peer, through: number) {
    while (peer.cursor < through && peer.state !== 'closed') {
      const page = await readEvents(this.pool, peer.matchId, peer.cursor, through);
      if (!page.length) throw new Error('Replay gap');
      for (const event of page) {
        const deadline = Date.now() + 10_000;
        while (peer.socket.bufferedAmount > 512 * 1024 && peer.socket.readyState === WebSocket.OPEN) {
          if (Date.now() >= deadline) throw new Error('Slow replay');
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
    if (peer.pending.size > 512) peer.socket.close(1013, 'Replay backlog');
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
  private async reconcile() {
    if (this.repairing) return;
    this.repairing = true;
    try {
      for (const [matchId, room] of this.rooms) {
        const peers = [...room].filter(peer => peer.state === 'live' && !peer.busy);
        if (!peers.length) continue;
        let cursor = Math.min(...peers.map(peer => peer.cursor));
        const through = sequence((await getMatch(this.pool, matchId)).last_seq);
        while (cursor < through) {
          const events = await readEvents(this.pool, matchId, cursor, through);
          if (!events.length) break;
          for (const event of events) this.broadcast(event);
          cursor = events[events.length - 1].seq;
        }
      }
    } catch { /* A later poll repairs transient read failures. */ }
    finally { this.repairing = false; }
  }
  close() {
    clearInterval(this.heartbeat); clearInterval(this.repair);
    this.server.off('upgrade', this.upgrade);
    for (const room of this.rooms.values()) for (const peer of room) peer.socket.close(1012, 'Restarting');
    this.wss.close();
  }
}
