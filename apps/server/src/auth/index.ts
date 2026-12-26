import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { Router, type Request, type RequestHandler } from 'express';
import { LoginSchema, SignupSchema, type User } from '@krikbuzz/contracts';
import { HttpError, isUniqueViolation } from '../errors.js';

type StoredUser = User & { password_hash: string };
function publicUser(row: StoredUser): User {
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}
export function hashPassword(password: string) {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

const issuer = 'krikbuzz-live';
const audience = 'krikbuzz-fans';
const AUTH_WINDOW_MS = 60_000;
const AUTH_MAX_ATTEMPTS = 120;

const authRateScript = `
local t = redis.call('TIME')
local now = tonumber(t[1])*1000 + math.floor(tonumber(t[2])/1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ${AUTH_WINDOW_MS})
if redis.call('ZCARD', KEYS[1]) >= ${AUTH_MAX_ATTEMPTS} then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1, math.ceil((tonumber(oldest[2]) + ${AUTH_WINDOW_MS} - now) / 1000))
end
redis.call('ZADD', KEYS[1], now, ARGV[1])
redis.call('PEXPIRE', KEYS[1], ${AUTH_WINDOW_MS + 1})
return 0
`;

export function createAuth(
  pool: Pool,
  secret: string,
  redis: Redis | null = null,
  options: { scaleMode?: boolean } = {},
) {
  const router = Router();
  const dummy = hashPassword(randomUUID());
  let activeHashes = 0;
  async function boundedHash<T>(operation: () => Promise<T>): Promise<T> {
    if (activeHashes >= 16) throw new HttpError(503, 'Authentication is busy. Please try again.');
    activeHashes++;
    try { return await operation(); }
    finally { activeHashes--; }
  }
  const tokenFor = (user: User) => jwt.sign({ email: user.email, name: user.name, role: user.role }, secret, {
    subject: user.id, algorithm: 'HS256', expiresIn: '1h', issuer, audience,
  });

  const attempts = new Map<string, number[]>();
  function limitInMemory(key: string) {
    const now = Date.now();
    if (attempts.size > 1000) {
      for (const [ip, stamps] of attempts) {
        if ((stamps.at(-1) ?? 0) <= now - AUTH_WINDOW_MS) attempts.delete(ip);
      }
    }
    const times = (attempts.get(key) ?? []).filter((time) => time > now - AUTH_WINDOW_MS);
    if (times.length >= AUTH_MAX_ATTEMPTS) {
      const retryAfter = Math.max(1, Math.ceil((times[0]! + AUTH_WINDOW_MS - now) / 1000));
      attempts.set(key, times);
      throw new HttpError(429, 'Too many authentication attempts', { retryAfter });
    }
    times.push(now);
    attempts.set(key, times);
  }

  async function limit(req: Request) {
    const key = req.ip ?? 'unknown';
    if (redis) {
      let wait: number;
      try {
        wait = Number(await redis.eval(authRateScript, 1, `ratelimit:auth:${key}`, randomUUID()));
      } catch {
        if (options.scaleMode) {
          throw new HttpError(503, 'Authentication temporarily unavailable');
        }
        console.warn('auth_ratelimit_fallback');
        limitInMemory(key);
        return;
      }
      if (wait > 0) {
        throw new HttpError(429, 'Too many authentication attempts', { retryAfter: wait });
      }
      return;
    }
    limitInMemory(key);
  }

  router.post('/signup', async (req, res) => {
    await limit(req);
    const { email, name, password } = SignupSchema.parse(req.body);
    const hash = await boundedHash(() => hashPassword(password));
    try {
      const { rows } = await pool.query<StoredUser>(
        "INSERT INTO users (id,email,name,password_hash,role) VALUES ($1,$2,$3,$4,'fan') RETURNING id,email,name,role,password_hash",
        [randomUUID(), email, name, hash],
      );
      const user = publicUser(rows[0]);
      res.status(201).json({ token: tokenFor(user), user });
    } catch (error) {
      if (isUniqueViolation(error)) throw new HttpError(409, 'Email already registered');
      throw error;
    }
  });
  router.post('/login', async (req, res) => {
    await limit(req);
    const { email, password } = LoginSchema.parse(req.body);
    const { rows } = await pool.query<StoredUser>('SELECT id,email,name,role,password_hash FROM users WHERE email=$1', [email]);
    const row = rows[0];
    const hash = row?.password_hash ?? await dummy;
    const valid = await boundedHash(() => argon2.verify(hash, password));
    if (!row || !valid) throw new HttpError(401, 'Invalid email or password');
    const user = publicUser(row);
    res.json({ token: tokenFor(user), user });
  });
  async function authenticate(req: Request): Promise<User> {
    const match = /^Bearer ([^ ]+)$/i.exec(req.header('authorization') ?? '');
    if (!match) throw new HttpError(401, 'Authentication required');
    let subject: string;
    try {
      const decoded = jwt.verify(match[1], secret, { algorithms: ['HS256'], issuer, audience });
      if (typeof decoded === 'string' || typeof decoded.sub !== 'string') throw new Error('Invalid subject');
      subject = decoded.sub;
    } catch { throw new HttpError(401, 'Invalid or expired token'); }
    const { rows } = await pool.query<StoredUser>('SELECT id,email,name,role,password_hash FROM users WHERE id::text=$1', [subject]);
    if (!rows[0]) throw new HttpError(401, 'Invalid or expired token');
    return publicUser(rows[0]);
  }
  const requireAuth: RequestHandler = async (req, res, next) => {
    res.locals.user = await authenticate(req);
    next();
  };
  const requireAdmin: RequestHandler = (_req, res, next) => {
    if ((res.locals.user as User | undefined)?.role !== 'admin') throw new HttpError(403, 'Admin role required');
    next();
  };
  return { router, requireAuth, requireAdmin, authenticate };
}
