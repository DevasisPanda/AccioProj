import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import Redis from 'ioredis';
import { expect, it } from 'vitest';
import { MatchEventSchema, type MatchEvent } from '@krikbuzz/contracts';
import {
  createRedisBudgetAdapter, getAiStatus, refreshAiBudgetStatus, resetAiState, setSharedBudgetAdapter, type AiConfig,
} from '@krikbuzz/ai';
import { appendBall } from '../../apps/server/src/matches/append.js';
import { RoomHub } from '../../apps/server/src/realtime/hub.js';
import { SocketObserver } from '../contract/socket.js';
import type { Listener } from '../contract/harness.js';
import { withMatchFixture } from './match-fixture.js';

it('SCALE-1 WS-2 AI-1 AI-5 CHAT-3 PRED-3 recovers missed chat, commentary, leaderboard, and innings_summary after Redis gap with no later ball', async () => {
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

it('SCALE-1 WS-2 recovers committed side events over a real Redis subscriber disconnect and reconnect with no later ball', async () => {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required for real Redis interruption recovery test');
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
    const prefix = `krikbuzz:test:r8:${randomUUID()}:`;
    const sub = new Redis(redisUrl, { maxRetriesPerRequest: 1, commandTimeout: 2000 });
    const pub = new Redis(redisUrl, { maxRetriesPerRequest: 1, commandTimeout: 2000 });
    let observer: SocketObserver | undefined;
    let connectedOnce = false;
    let hadGap = false;
    let recoverPromise: Promise<void> | undefined;
    try {
      await sub.psubscribe(`${prefix}*`);
      connectedOnce = true;
      sub.on('pmessage', (_pattern, _channel, data) => {
        try { hub.broadcast(MatchEventSchema.parse(JSON.parse(data))); } catch { /* ignore invalid */ }
      });
      sub.on('ready', () => {
        if (!connectedOnce || !hadGap) return;
        void sub.psubscribe(`${prefix}*`).then(() => {
          hadGap = false;
          recoverPromise = hub.onSubscriberRecovered();
        });
      });

      const first = await appendBall(pool, matchId, 'manual', 2000);
      expect(first?.seq).toBe(1);
      observer = new SocketObserver(listener, `matchId=${encodeURIComponent(matchId)}&since=1`);
      await observer.sync();

      // Drop only the subscriber connection (simulating a real Redis pub/sub interruption).
      hadGap = true;
      const reconnected = once(sub, 'ready');
      sub.disconnect(true);

      // Commit side events and publish while subscriber is disconnected; NO subsequent ball is committed.
      await pool.query(
        `UPDATE balls SET commentary='Late line recovered after Redis drop!', commentary_source='fallback'
         WHERE match_id=$1 AND seq=1`,
        [matchId],
      );
      const chatId = randomUUID();
      await pool.query(
        `INSERT INTO chat_messages(id,match_id,user_id,user_name,text)
         VALUES($1,$2,$3,$4,'Hello after reconnect!')`,
        [chatId, matchId, fan.id, fan.name],
      );
      await pool.query(
        `INSERT INTO innings_summaries(match_id,match_cycle,innings,through_seq,summary_text,highlights_json)
         VALUES($1,1,1,1,'Recovered summary after Redis drop.',$2)`,
        [matchId, JSON.stringify(['Fact 1', 'Fact 2', 'Fact 3'])],
      );
      await pub.publish(`${prefix}${matchId}`, JSON.stringify({
        type: 'commentary', matchId, seq: 1, commentary: 'Late line recovered after Redis drop!',
      }));

      sub.connect();
      await reconnected;
      await observer.until(() => {
        const frames = observer!.frames.map((frame) => MatchEventSchema.parse(frame));
        return (
          frames.some((e) => e.type === 'commentary' && e.commentary === 'Late line recovered after Redis drop!') &&
          frames.some((e) => e.type === 'chat' && e.message.id === chatId) &&
          frames.some((e) => e.type === 'innings_summary' && e.summary.throughSeq === 1) &&
          frames.some((e) => e.type === 'leaderboard' && e.throughSeq === 1)
        );
      }, 10_000);
      if (recoverPromise) await recoverPromise;
      expect((await pool.query<{ last_seq: string }>('SELECT last_seq FROM matches WHERE id=$1', [matchId])).rows[0]?.last_seq).toBe('1');
    } finally {
      await observer?.close();
      hub.close();
      sub.disconnect();
      pub.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}, 25_000);

it('AI-1 AI-3 enforces shared Redis 7 AI budget Lua script, flips status on exhaustion, and refreshes read-only', async () => {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required for real Redis AI budget test');
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, commandTimeout: 2000 });
  const keyPrefix = `krikbuzz:test:ai-budget:${randomUUID()}`;
  const cfg: AiConfig = {
    llmMode: 'real',
    llmProvider: 'openai',
    llmApiKey: 'synthetic-key',
    llmModel: 'synthetic-model',
    aiDailyBudget: 1,
    aiMinuteBudget: 1,
  };
  try {
    resetAiState();
    const adapter = createRedisBudgetAdapter(redis, keyPrefix);
    setSharedBudgetAdapter(adapter);
    // Unobserved Redis adapter reports honest unknown state until checked.
    expect(getAiStatus(cfg)).toMatchObject({ mode: 'real', status: 'limited', label: 'AI budget status unknown' });
    await refreshAiBudgetStatus(cfg);
    expect(getAiStatus(cfg)).toMatchObject({ mode: 'real', status: 'available', label: 'Live AI' });

    const now = Date.now();
    expect(await adapter.consume('ask', 'interactive', { dailyBudget: 1, minuteBudget: 1 }, now)).toEqual({ allowed: true });
    expect(getAiStatus(cfg)).toMatchObject({ mode: 'real', status: 'limited', label: 'AI budget limit reached' });
    expect(await adapter.consume('ask', 'interactive', { dailyBudget: 1, minuteBudget: 1 }, now)).toEqual({
      allowed: false,
      reason: 'daily_budget',
    });
    await refreshAiBudgetStatus(cfg);
    expect(getAiStatus(cfg)).toMatchObject({ mode: 'real', status: 'limited', label: 'AI budget limit reached' });
  } finally {
    resetAiState();
    await redis.del(`${keyPrefix}:min`, `${keyPrefix}:day`).catch(() => undefined);
    redis.disconnect();
  }
}, 15_000);
