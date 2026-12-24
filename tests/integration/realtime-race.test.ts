import { createServer } from 'node:http';
import { once } from 'node:events';
import WebSocket from 'ws';
import { expect, it, vi } from 'vitest';
import type { Pool } from '@krikbuzz/db';
import { appendBall } from '../../apps/server/src/matches/append.js';
import { RoomHub } from '../../apps/server/src/realtime/hub.js';
import { SocketObserver } from '../contract/socket.js';
import type { Listener } from '../contract/harness.js';
import { withMatchFixture } from './match-fixture.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function within<T>(pending: Promise<T>, error: string): Promise<T> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error(error)), 3000);
    })]);
  } finally { clearTimeout(deadline); }
}

function stallReplay(pool: Pool, matchId: string) {
  const blocked = deferred();
  const release = deferred();
  // Delay only the first cursor read for this match. PostgreSQL answers every actual query.
  let stalled = false;
  const database = new Proxy(pool, {
    get(target, key, receiver) {
      if (key !== 'query') return Reflect.get(target, key, receiver);
      return async (text: string, values?: unknown[]) => {
        if (!stalled && text.includes('FROM balls') && values?.[0] === matchId && values[1] === 0) {
          stalled = true;
          blocked.resolve();
          await release.promise;
        }
        return target.query(text, values);
      };
    },
  });
  return { database, blocked, release };
}

async function withHub(pool: Pool, heartbeatMs: number, run: (hub: RoomHub, listener: Listener) => Promise<void>) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('Could not start fixture socket');
  const origin = `http://127.0.0.1:${address.port}`;
  const hub = new RoomHub(server, pool, origin, false, heartbeatMs);
  try {
    await run(hub, { origin, adminEmail: '', adminPassword: '', close: async () => {} });
  } finally {
    hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it('WS-2 F5 orders replay and live deliveries while out-of-order notifications arrive', async () => {
  await withMatchFixture(async (pool, matchId) => {
    const rng = vi.spyOn(Math, 'random');
    const next = async (ticket: number) => {
      rng.mockReturnValue(ticket);
      const event = await appendBall(pool, matchId, 'manual', 2000);
      if (!event) throw new Error('Fixture delivery did not commit');
      return event;
    };
    try {
      await next(0);
      await next(0.3);
      const third = await next(0.8);
      const { database, blocked, release } = stallReplay(pool, matchId);
      await withHub(database, 20_000, async (hub, listener) => {
        const socket = new SocketObserver(listener, `matchId=${matchId}&since=0`);
        try {
          await within(blocked.promise, 'Replay did not hit the barrier');
          const fourth = await next(0.87);
          const fifth = await next(0.3);
          const commentary = { type: 'commentary' as const, matchId, seq: 2, commentary: 'One run on ball two.' };
          for (const event of [third, fifth, fourth, fourth, commentary, commentary]) hub.broadcast(event);
          release.resolve();
          await socket.sync();
          expect(socket.frames.map(({ type }) => type)).toEqual(['ball', 'ball', 'ball', 'ball', 'ball', 'commentary', 'synced']);
          expect(socket.balls().map(({ seq, scoreboard }) => [seq, (scoreboard as { runs: number }).runs])).toEqual([
            [1, 0], [2, 1], [3, 5], [4, 11], [5, 12],
          ]);
          expect(socket.frames.at(-2)).toEqual(commentary);
          expect(socket.frames.at(-1)).toMatchObject({ type: 'synced', throughSeq: 5 });
          const sixth = await next(0);
          hub.broadcast(sixth);
          await socket.until(() => socket.balls().length === 6);
          expect(socket.balls().at(-1)).toMatchObject({ seq: 6, serverTimestamp: sixth.serverTimestamp });
        } finally { release.resolve(); await socket.close(); }
      });
    } finally { rng.mockRestore(); }
  });
}, 12_000);

it('WS-3 drops a missed-pong peer and survives a closed replay with healthy peers still live', async () => {
  await withMatchFixture(async (pool, matchId) => {
    await appendBall(pool, matchId, 'manual', 2000);
    const { database, blocked, release } = stallReplay(pool, matchId);
    await withHub(database, 300, async (hub, listener) => {
      const healthy = new SocketObserver(listener, `matchId=${matchId}&since=1`);
      const abandoned = new SocketObserver(listener, `matchId=${matchId}&since=0`);
      const silent = new WebSocket(`${listener.origin.replace('http:', 'ws:')}/ws?matchId=${matchId}&since=1`, { autoPong: false });
      const closedSilent = once(silent, 'close');
      try {
        await healthy.sync();
        await within(blocked.promise, 'Replay did not hit the barrier');
        await abandoned.close();
        release.resolve();
        const [closeCode] = await within(closedSilent, 'Missing pong did not close');
        expect(closeCode).toBe(1006);
        const event = await appendBall(pool, matchId, 'manual', 2000);
        if (!event) throw new Error('Fixture delivery did not commit');
        hub.broadcast(event);
        await healthy.until(() => healthy.balls().length === 1);
        expect(healthy.balls()[0]).toMatchObject({ seq: 2 });
        expect(abandoned.frames).toEqual([]);
        const rejoined = new SocketObserver(listener, `matchId=${matchId}&since=0`);
        try {
          await rejoined.sync();
          expect(rejoined.balls().map(({ seq }) => seq)).toEqual([1, 2]);
        } finally { await rejoined.close(); }
      } finally {
        release.resolve();
        silent.terminate();
        await Promise.all([abandoned.close(), healthy.close()]);
      }
    });
  });
}, 10_000);

it('WS-3 isolates excessive buffered bytes and an asynchronous send error from a healthy peer', async () => {
  await withMatchFixture(async (pool, matchId) => {
    await withHub(pool, 20_000, async (hub, listener) => {
      const clients: SocketObserver[] = [];
      const openClient = () => {
        const client = new SocketObserver(listener, `matchId=${matchId}&since=0`);
        clients.push(client);
        return client;
      };
      const openWithServerPeer = async () => {
        const inspect = vi.spyOn(WebSocket.prototype, 'send');
        try {
          const client = openClient();
          await client.sync();
          const sync = inspect.mock.calls.findIndex(([data]) => typeof data === 'string' && data.includes('"type":"synced"'));
          const server = inspect.mock.contexts[sync];
          if (!(server instanceof WebSocket) || server === client.socket) throw new Error('Could not identify the joined server peer');
          return { client, server };
        } finally { inspect.mockRestore(); }
      };
      try {
        const healthy = openClient();
        await healthy.sync();
        const slow = await openWithServerPeer();
        const broken = await openWithServerPeer();
        // Inject transport failures on the two selected server peers only after real joins.
        const backlog = vi.spyOn(slow.server, 'bufferedAmount', 'get').mockReturnValue(1024 * 1024 + 1);
        const sendError = vi.spyOn(broken.server, 'send').mockImplementation((_data, ...args: unknown[]) => {
          const complete = args.find((value) => typeof value === 'function');
          if (!complete) throw new Error('Expected the hub to observe async send completion');
          queueMicrotask(() => complete(new Error('Injected transport write error')));
        });
        try {
          const slowClosed = once(slow.client.socket, 'close');
          const brokenClosed = once(broken.client.socket, 'close');
          const event = await appendBall(pool, matchId, 'manual', 2000);
          if (!event) throw new Error('Fixture delivery did not commit');
          hub.broadcast(event);
          const [[slowCode], [brokenCode]] = await within(Promise.all([slowClosed, brokenClosed]), 'Faulty peers did not close');
          expect(slowCode).toBe(1013);
          expect(brokenCode).toBe(1006);
          expect(sendError).toHaveBeenCalledOnce();
          expect(slow.client.balls()).toEqual([]);
          expect(broken.client.balls()).toEqual([]);
          await healthy.until(() => healthy.balls().length === 1);
          const next = await appendBall(pool, matchId, 'manual', 2000);
          if (!next) throw new Error('Second fixture delivery did not commit');
          hub.broadcast(next);
          await healthy.until(() => healthy.balls().length === 2);
          expect(healthy.balls().map(({ seq }) => seq)).toEqual([1, 2]);
          expect(sendError).toHaveBeenCalledOnce();
        } finally { sendError.mockRestore(); backlog.mockRestore(); }
      } finally { await Promise.all(clients.map((client) => client.close())); }
    });
  });
}, 12_000);
