import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import Redis from 'ioredis';
import { createRedisBudgetAdapter, setSharedBudgetAdapter } from '@krikbuzz/ai';
import { createPool } from '@krikbuzz/db';
import { loadConfig } from '../../../infra/config.js';
import { startWorker } from './worker.js';

export { startWorker };

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await pool.query('SELECT 1');
  const redis = config.redisEnabled
    ? new Redis(config.redisUrl!, { maxRetriesPerRequest: 1, commandTimeout: 1000 })
    : null;
  if (redis) {
    redis.on('error', () => console.warn('worker_redis_unavailable'));
    const budgetPrefix = config.nodeEnv === 'test' ? 'krikbuzz:test:ai:budget' : 'krikbuzz:ai:budget';
    setSharedBudgetAdapter(createRedisBudgetAdapter(redis, budgetPrefix));
  }
  const close = startWorker(pool, config);
  async function shutdown() {
    await close();
    setSharedBudgetAdapter(null);
    redis?.disconnect();
    await pool.end();
  }
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('worker_start_failed'); process.exitCode = 1; });
}
