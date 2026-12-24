import 'dotenv/config';
import { createServer } from 'node:http';
import Redis from 'ioredis';
import { MatchEventSchema } from '@krikbuzz/contracts';
import { createPool, migrate, seed } from '@krikbuzz/db';
import { loadConfig } from '../../../infra/config.js';
import { createApp } from './app.js';
import { RoomHub } from './realtime/hub.js';
import { beginRelay } from './realtime/outbox.js';
import { startScheduler } from './matches/append.js';
import { startWorker } from '../../worker/src/main.js';

async function main() {
  const config = loadConfig(process.env,{requireAdmin:true});
  const pool = createPool(config.databaseUrl);
  await migrate(pool);
  await seed(pool,{adminEmail:config.adminEmail!,adminPassword:config.adminPassword!});
  const redis = config.redisEnabled ? new Redis(config.redisUrl!, {maxRetriesPerRequest:1, commandTimeout:1000}) : null;
  const subscriber = redis?.duplicate();
  redis?.on('error', () => console.warn('redis_command_unavailable'));
  subscriber?.on('error', () => console.warn('redis_subscriber_unavailable'));
  let wake = () => {};
  const app = createApp(pool,config,redis,() => wake());
  const server = createServer(app);
  const hub = new RoomHub(server,pool,config.publicOrigin,config.nodeEnv !== 'production');
  const roomPrefix = config.nodeEnv === 'test' ? 'krikbuzz:test:match:' : 'krikbuzz:match:';
  if (subscriber) {
    subscriber.on('ready',() => { void subscriber.psubscribe(roomPrefix+'*').catch(()=>console.warn('redis_subscription_pending')); });
    subscriber.on('pmessage',(_pattern,_channel,data) => {
      try { hub.broadcast(MatchEventSchema.parse(JSON.parse(data))); } catch { console.warn('invalid_room_event'); }
    });
    try { await subscriber.psubscribe(roomPrefix+'*'); }
    catch { console.warn('redis_subscription_pending'); }
  }
  const relay = beginRelay(pool,event => hub.broadcast(event),redis ? event => redis.publish(roomPrefix+event.matchId,JSON.stringify(event)) : null);
  wake = relay.wake;
  const stopWorker = process.env.ENABLE_WORKER === 'false' ? async () => {} : startWorker(pool,config);
  const stopScheduler = config.enableSimulator ? startScheduler(pool,config.ballIntervalMs,wake) : () => {};
  server.listen(config.port,'0.0.0.0',() => console.log('krikbuzz_ready',config.instanceId,config.port));
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    stopScheduler(); relay.close(); hub.close(); await stopWorker();
    server.close();
    redis?.disconnect(); subscriber?.disconnect();
    await pool.end();
  };
  process.on('SIGINT',()=>{void stop();});
  process.on('SIGTERM',()=>{void stop();});
}
main().catch(error => {
  console.error('startup_failed',error instanceof Error ? error.name : 'Unknown');
  process.exit(1);
});
