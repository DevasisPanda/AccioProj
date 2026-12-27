import 'dotenv/config';
import { createServer } from 'node:http';
import Redis from 'ioredis';
import { MatchEventSchema } from '@krikbuzz/contracts';
import { createRedisBudgetAdapter, setSharedBudgetAdapter } from '@krikbuzz/ai';
import { createPool, migrate, seed } from '@krikbuzz/db';
import { loadConfig } from '../../../infra/config.js';
import { createApp } from './app.js';
import { RoomHub } from './realtime/hub.js';
import { beginRelay } from './realtime/outbox.js';
import { startScheduler } from './matches/append.js';
import { startWorker } from '../../worker/src/main.js';

async function verifyRedisReady(redis: Redis, timeoutMs = 5000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      redis.ping(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Redis readiness timeout')), timeoutMs);
      }),
    ]);
    if (result !== 'PONG') throw new Error('Unexpected Redis ping response');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let startupStage = 'config';

async function main() {
  startupStage = 'config';
  const scaleRequested = process.env.SCALE_MODE === 'true';
  const config = loadConfig(process.env, { requireAdmin: true, scale: scaleRequested });
  const pool = createPool(config.databaseUrl);
  startupStage = 'migrate';
  await migrate(pool);
  startupStage = 'seed';
  await seed(pool, { adminEmail: config.adminEmail!, adminPassword: config.adminPassword! });

  startupStage = 'redis';

  const redis = config.redisEnabled
    ? new Redis(config.redisUrl!, { maxRetriesPerRequest: 1, commandTimeout: 1000 })
    : null;
  const subscriber = redis?.duplicate() ?? null;

  let redisStatus = config.redisEnabled ? 'connecting' : 'disabled';
  let subscriberStatus = config.redisEnabled ? 'connecting' : 'disabled';
  let subscriberConnectedOnce = false;
  let subscriberDisconnectedAt: number | null = null;

  const onRedisReady = () => { redisStatus = 'ready'; };
  const onRedisReconnecting = () => { redisStatus = 'reconnecting'; };
  const onRedisClose = () => { redisStatus = 'disconnected'; };
  const onRedisError = () => {
    redisStatus = 'disconnected';
    console.warn('redis_command_unavailable');
  };

  if (redis) {
    redis.on('ready', onRedisReady);
    redis.on('reconnecting', onRedisReconnecting);
    redis.on('close', onRedisClose);
    redis.on('error', onRedisError);
    const budgetPrefix = config.nodeEnv === 'test' ? 'krikbuzz:test:ai:budget' : 'krikbuzz:ai:budget';
    setSharedBudgetAdapter(createRedisBudgetAdapter(redis, budgetPrefix));
  }

  let hub: RoomHub | null = null;
  let relay: ReturnType<typeof beginRelay> | null = null;

  const roomPrefix = config.nodeEnv === 'test' ? 'krikbuzz:test:match:' : 'krikbuzz:match:';

  const onSubError = () => {
    subscriberStatus = 'disconnected';
    if (subscriberConnectedOnce && subscriberDisconnectedAt === null) {
      subscriberDisconnectedAt = Date.now();
    }
    console.warn('redis_subscriber_unavailable');
  };
  const onSubReconnecting = () => {
    subscriberStatus = 'reconnecting';
    if (subscriberConnectedOnce && subscriberDisconnectedAt === null) {
      subscriberDisconnectedAt = Date.now();
    }
  };
  const onSubClose = () => {
    subscriberStatus = 'disconnected';
    if (subscriberConnectedOnce && subscriberDisconnectedAt === null) {
      subscriberDisconnectedAt = Date.now();
    }
  };
  const onSubReady = () => {
    if (!subscriber) return;
    const hadGap = subscriberConnectedOnce && subscriberDisconnectedAt !== null;
    subscriberConnectedOnce = true;
    void subscriber.psubscribe(roomPrefix + '*').then(() => {
      subscriberStatus = 'ready';
      if (hadGap) {
        subscriberDisconnectedAt = null;
        void hub?.onSubscriberRecovered();
      }
    }).catch(() => {
      subscriberStatus = 'disconnected';
      console.warn('redis_subscription_pending');
    });
  };
  const onSubMessage = (_pattern: string, _channel: string, data: string) => {
    try { hub?.broadcast(MatchEventSchema.parse(JSON.parse(data))); }
    catch { console.warn('invalid_room_event'); }
  };

  if (subscriber) {
    subscriber.on('error', onSubError);
    subscriber.on('reconnecting', onSubReconnecting);
    subscriber.on('close', onSubClose);
    subscriber.on('ready', onSubReady);
    subscriber.on('pmessage', onSubMessage);
  }

  startupStage = 'subscribe';
  if (config.scaleMode) {
    if (!redis || !subscriber) {
      throw new Error('Redis is required when SCALE_MODE=true');
    }
    try {
      await verifyRedisReady(redis);
      redisStatus = 'ready';
      await subscriber.psubscribe(roomPrefix + '*');
      subscriberConnectedOnce = true;
      subscriberStatus = 'ready';
    } catch (error) {
      redis.disconnect();
      subscriber.disconnect();
      await pool.end();
      throw error;
    }
  } else if (subscriber) {
    try {
      await subscriber.psubscribe(roomPrefix + '*');
      subscriberConnectedOnce = true;
      subscriberStatus = 'ready';
    } catch {
      subscriberStatus = 'disconnected';
      console.warn('redis_subscription_pending');
    }
  }

  let wake = () => {};
  const app = createApp(pool, config, redis, () => wake(), {
    redisStatus: () => redisStatus,
    subscriberStatus: () => subscriberStatus,
    hubMetrics: () => hub?.getMetrics() ?? null,
    relayMetrics: () => relay?.getMetrics() ?? null,
  });
  const server = createServer(app);
  hub = new RoomHub(
    server,
    pool,
    config.publicOrigin,
    config.nodeEnv !== 'production',
    20_000,
    { instanceId: config.instanceId, exposeInstanceId: config.exposeInstanceId },
  );
  relay = beginRelay(
    pool,
    (event) => hub!.broadcast(event),
    redis ? (event) => redis.publish(roomPrefix + event.matchId, JSON.stringify(event)) : null,
  );
  wake = relay.wake;
  const stopWorker = process.env.ENABLE_WORKER === 'false' ? async () => {} : startWorker(pool, config);
  const stopScheduler = config.enableSimulator ? startScheduler(pool, config.ballIntervalMs, wake) : () => {};

  startupStage = 'listen';
  server.listen(config.port, '0.0.0.0', () => console.log('krikbuzz_ready', config.instanceId, config.port));

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    stopScheduler();
    relay?.close();
    hub?.close();
    await stopWorker();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (redis) {
      redis.off('ready', onRedisReady);
      redis.off('reconnecting', onRedisReconnecting);
      redis.off('close', onRedisClose);
      redis.off('error', onRedisError);
      setSharedBudgetAdapter(null);
      redis.disconnect();
    }
    if (subscriber) {
      subscriber.off('error', onSubError);
      subscriber.off('reconnecting', onSubReconnecting);
      subscriber.off('close', onSubClose);
      subscriber.off('ready', onSubReady);
      subscriber.off('pmessage', onSubMessage);
      subscriber.disconnect();
    }
    await pool.end();
  };
  const onSigint = () => { void stop(); };
  const onSigterm = () => { void stop(); };
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
}

main().catch((error) => {
  const name = error instanceof Error ? error.name : 'Unknown';
  const message = error instanceof Error ? error.message : '';
  // loadConfig() messages deliberately omit configured values and secrets.
  if (message.startsWith('Invalid configuration: ')) {
    console.error('startup_failed', startupStage, name, message);
  } else {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
    const safeCode = typeof rawCode === 'string' && /^[A-Z0-9_]{2,32}$/.test(rawCode) ? rawCode : undefined;
    if (safeCode) {
      console.error('startup_failed', startupStage, name, `code=${safeCode}`);
    } else {
      console.error('startup_failed', startupStage, name);
    }
  }
  process.exit(1);
});
