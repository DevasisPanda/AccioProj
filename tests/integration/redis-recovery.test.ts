import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { MatchEventSchema, type MatchEvent } from '@krikbuzz/contracts';
import { appendBall } from '../../apps/server/src/matches/append.js';
import { RoomHub } from '../../apps/server/src/realtime/hub.js';
import { SocketObserver } from '../contract/socket.js';
import type { Listener } from '../contract/harness.js';
import { withMatchFixture } from './match-fixture.js';

it('recovers missed chat, commentary, leaderboard, and innings_summary after Redis gap with no later ball', async () => {
  await withMatchFixture(async (pool, matchId, addFan) => {
    const fan = await addFan();
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address !== 'object') throw new Error('Could not allocate test listener');
    const origin = `http://127.0.0.1:${address.port}`;
    const hub = new RoomHub(server, pool, origin);
    const listener: Listener = { origin, adminEmail: '', adminPassword: '', close: async () => {} };
    let observer: SocketObserver | undefined;
    try {
      const first = await appendBall(pool, matchId, 'manual', 2000);
      expect(first?.seq).toBe(1);

      observer = new SocketObserver(listener, `matchId=${encodeURIComponent(matchId)}&since=1`);
      await observer.sync();

      // Simulate side events committed on another node while Redis pub/sub was disconnected.
      await pool.query(
        `UPDATE balls SET commentary='Cracking drive through extra cover!', commentary_source='fallback'
         WHERE match_id=$1 AND seq=1`,
        [matchId],
      );
      const chatId = randomUUID();
      await pool.query(
        `INSERT INTO chat_messages(id,match_id,user_id,user_name,text)
         VALUES($1,$2,$3,$4,'What a shot!')`,
        [chatId, matchId, fan.id, fan.name],
      );
      await pool.query(
        `INSERT INTO innings_summaries(match_id,match_cycle,innings,through_seq,summary_text,highlights_json)
         VALUES($1,1,1,1,'Solid start after the opener.',$2)`,
        [matchId, JSON.stringify(['Highlight one', 'Highlight two', 'Highlight three'])],
      );

      // No subsequent ball is committed; recovery must come purely from onSubscriberRecovered().
      await hub.onSubscriberRecovered();

      const active = observer;
      const parsedEvents = (): MatchEvent[] => active.frames.map((frame) => MatchEventSchema.parse(frame));
      await active.until(() => {
        const snapshot = parsedEvents();
        return (
          snapshot.some((e) => e.type === 'commentary' && e.seq === 1) &&
          snapshot.some((e) => e.type === 'chat' && e.message.id === chatId) &&
          snapshot.some((e) => e.type === 'innings_summary' && e.matchCycle === 1 && e.innings === 1) &&
          snapshot.some((e) => e.type === 'leaderboard' && e.matchCycle === 1 && e.throughSeq === 1)
        );
      });
      const frames = parsedEvents();
      expect(frames.some((e) => e.type === 'commentary' && e.commentary === 'Cracking drive through extra cover!')).toBe(true);
      expect(frames.some((e) => e.type === 'chat' && e.message.id === chatId)).toBe(true);
      expect(frames.some((e) => e.type === 'innings_summary' && e.summary.throughSeq === 1)).toBe(true);
      expect(frames.some((e) => e.type === 'leaderboard' && e.throughSeq === 1)).toBe(true);
      expect(hub.getMetrics().activeClients).toBe(1);
    } finally {
      await observer?.close();
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}, 20_000);
