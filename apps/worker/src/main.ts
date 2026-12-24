import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { createPool } from '@krikbuzz/db';
import { loadConfig } from '../../../infra/config.js';
import { startWorker } from './worker.js';

export { startWorker };

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await pool.query('SELECT 1');
  const close = startWorker(pool, config);
  async function shutdown() {
    await close();
    await pool.end();
  }
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('worker_start_failed'); process.exitCode = 1; });
}
