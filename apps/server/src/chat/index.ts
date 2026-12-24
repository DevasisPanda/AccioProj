import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { type Message, type User } from '@krikbuzz/contracts';
import type { AppConfig } from '../../../../infra/config.js';
import { moderate } from '@krikbuzz/ai';
import { enqueueEvent } from '../realtime/outbox.js';
import { withTransaction } from '@krikbuzz/db';
import { HttpError } from '../errors.js';

const rateScript = `
local t = redis.call('TIME')
local now = tonumber(t[1])*1000 + math.floor(tonumber(t[2])/1000)
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-10000)
if redis.call('ZCARD',KEYS[1])>=5 then
 local oldest=redis.call('ZRANGE',KEYS[1],0,0,'WITHSCORES')
 return math.max(1,math.ceil((tonumber(oldest[2])+10000-now)/1000))
end
redis.call('ZADD',KEYS[1],now,ARGV[1])
redis.call('PEXPIRE',KEYS[1],10001)
return 0
`;
export function makeLimiter(redis: Redis | null) {
  const windows = new Map<string, number[]>();
  return async (id: string) => {
    let wait: number;
    if (redis) {
      try { wait = Number(await redis.eval(rateScript, 1, 'ratelimit:chat:'+id, randomUUID())); }
      catch { throw new HttpError(503, 'Chat temporarily unavailable'); }
    } else {
      const now = Date.now();
      if (windows.size > 1000) for (const [key, stamps] of windows) if (stamps.at(-1)! <= now - 10000) windows.delete(key);
      const times = (windows.get(id) ?? []).filter(time => time > now - 10000);
      wait = times.length >= 5 ? Math.ceil((times[0] + 10000 - now) / 1000) : 0;
      if (!wait) times.push(now);
      windows.set(id, times);
    }
    if (wait) throw new HttpError(429, 'Rate limit exceeded. Max 5 messages per 10 seconds.', { retryAfter: wait });
  };
}
interface MessageRow { id: string; match_id: string; user_id: string; user_name: string; text: string; created_at: Date }
const view = (row: MessageRow): Message => ({ id: row.id, matchId: row.match_id, userId: row.user_id, userName: row.user_name, text: row.text, createdAt: row.created_at.toISOString() });
export async function postChat(pool: Pool, config: AppConfig, matchId: string, user: User, text: string, reserve: (id: string) => Promise<void>) {
  await reserve(user.id);
  const result = await moderate(text, config);
  if (!result) throw new HttpError(503, 'Moderation temporarily unavailable');
  if (!result.allowed) throw new HttpError(422, 'Message blocked by moderation', { reason: result.reason });
  return withTransaction(pool, async client => {
    const { rows } = await client.query<MessageRow>('INSERT INTO chat_messages(id,match_id,user_id,user_name,text) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [randomUUID(),matchId,user.id,user.name,text]);
    const message = view(rows[0]);
    await enqueueEvent(client, 'chat/'+message.id, { type:'chat', matchId, message });
    return message;
  });
}
export async function readChat(pool: Pool, matchId: string, limit: number) {
  const { rows } = await pool.query<MessageRow>('SELECT * FROM chat_messages WHERE match_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2', [matchId,limit]);
  return rows.reverse().map(view);
}
