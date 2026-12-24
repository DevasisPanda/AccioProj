import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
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
export function createAuth(pool: Pool, secret: string) {
  const router = Router();
  const dummy = hashPassword(randomUUID());
  let activeHashes = 0;
  async function boundedHash<T>(operation: () => Promise<T>): Promise<T> {
    if (activeHashes >= 16) throw new HttpError(503,'Authentication is busy. Please try again.');
    activeHashes++;
    try { return await operation(); }
    finally { activeHashes--; }
  }
  const tokenFor = (user: User) => jwt.sign({ email: user.email, name: user.name, role: user.role }, secret, {
    subject: user.id, algorithm: 'HS256', expiresIn: '1h', issuer, audience,
  });
  const attempts = new Map<string, { count: number; expires: number }>();
  function limit(req: Request) {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    if (attempts.size > 1000) for (const [ip, entry] of attempts) if (entry.expires <= now) attempts.delete(ip);
    const current = attempts.get(key);
    const entry = current && current.expires > now ? current : { count: 0, expires: now + 60_000 };
    if (entry.count >= 120) throw new HttpError(429, 'Too many authentication attempts', { retryAfter: Math.ceil((entry.expires - now) / 1000) });
    entry.count++;
    attempts.set(key, entry);
  }
  router.post('/signup', async (req, res) => {
    limit(req);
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
    limit(req);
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
