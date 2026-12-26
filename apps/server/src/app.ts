import express from 'express';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  ChatInputSchema,
  AskInputSchema,
  SimulateInputSchema,
  PushSubscribeInputSchema,
  PushUnsubscribeInputSchema,
  parseSince,
  parseBefore,
  parseLimit,
  parseCycle,
  parseInnings,
  type Summary,
  type User,
} from '@krikbuzz/contracts';
import { ask, getAiMetrics, getAiStatus } from '@krikbuzz/ai';
import { withTransaction } from '@krikbuzz/db';
import type { AppConfig } from '../../../infra/config.js';
import { createAuth } from './auth/index.js';
import { errorHandler, HttpError } from './errors.js';
import { appendBall } from './matches/append.js';
import { getMatch, listMatches, readBallsPage, readInningsScorecard, sequence, streamBalls } from './matches/read.js';
import { leaderboard, personalRank, predictionHistory, submitPrediction } from './predictions/index.js';
import { makeLimiter, postChat, readChat } from './chat/index.js';
import type { HubMetrics } from './realtime/hub.js';
import type { RelayMetrics } from './realtime/outbox.js';

export interface OpsStatusProvider {
  redisStatus: () => string;
  subscriberStatus: () => string;
  hubMetrics: () => HubMetrics | null;
  relayMetrics: () => RelayMetrics | null;
}

function parseSingleQueryString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `Invalid ${name}`);
  }
  return value.trim();
}

function isAllowedPushEndpoint(endpoint: string, allowedHosts: ReadonlyArray<string>): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  const hostname = url.hostname.toLowerCase();
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.hash &&
    (!url.port || url.port === '443') &&
    !hostname.startsWith('[') &&
    !hostname.endsWith(']') &&
    isIP(bare) === 0 &&
    allowedHosts.map((host) => host.toLowerCase()).includes(hostname)
  );
}

export function createApp(
  pool: Pool,
  config: AppConfig,
  redis: Redis | null,
  wake: () => void,
  ops?: OpsStatusProvider,
) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(express.json({ limit: '32kb' }));
  app.use((_req, res, next) => {
    res.setHeader('X-Request-Id', randomUUID());
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; connect-src 'self' ws: wss:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    );
    if (config.exposeInstanceId) {
      res.setHeader('X-Krikbuzz-Instance', config.instanceId);
    }
    next();
  });

  const auth = createAuth(pool, config.jwtSecret, redis, { scaleMode: config.scaleMode });
  const reserve = makeLimiter(redis);
  let answering = 0;

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/health', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ok' }); }
    catch { res.status(503).json({ status: 'unavailable' }); }
  });
  app.get('/api/ai/status', (_req, res) => {
    res.json(getAiStatus(config));
  });
  app.get('/api/ops/status', async (_req, res) => {
    const redisStatus = ops?.redisStatus() ?? (config.redisEnabled ? 'unknown' : 'disabled');
    const subscriberStatus = ops?.subscriberStatus() ?? (config.redisEnabled ? 'unknown' : 'disabled');
    const hubMetrics = ops?.hubMetrics() ?? null;
    const relayMetrics = ops?.relayMetrics() ?? null;
    try {
      const { rows } = await pool.query<{
        last_seq: string | null;
        last_commit_at: Date | null;
        pending_outbox: number;
        pending_jobs: number;
        failed_jobs: number;
      }>(`
        SELECT
          (SELECT COALESCE(MAX(last_seq), 0)::bigint FROM matches) AS last_seq,
          (SELECT MAX(created_at) FROM balls) AS last_commit_at,
          (SELECT COUNT(*)::int FROM outbox WHERE dispatched_at IS NULL) AS pending_outbox,
          (SELECT COUNT(*)::int FROM jobs WHERE state IN ('pending', 'running')) AS pending_jobs,
          (SELECT COUNT(*)::int FROM jobs WHERE state = 'failed') AS failed_jobs
      `);
      const row = rows[0]!;
      const lastCommitAgeMs = row.last_commit_at ? Math.max(0, Date.now() - row.last_commit_at.getTime()) : null;
      res.json({
        instanceId: config.instanceId,
        dbOk: true,
        redisStatus,
        subscriberStatus,
        lastSeq: sequence(row.last_seq ?? 0),
        lastCommitAgeMs,
        pendingOutbox: row.pending_outbox,
        pendingJobs: row.pending_jobs,
        failedJobs: row.failed_jobs,
        hubMetrics,
        relayMetrics,
        aiMetrics: getAiMetrics(),
      });
    } catch {
      res.status(503).json({
        instanceId: config.instanceId,
        dbOk: false,
        redisStatus,
        subscriberStatus,
        lastSeq: null,
        lastCommitAgeMs: null,
        pendingOutbox: null,
        pendingJobs: null,
        failedJobs: null,
        hubMetrics,
        relayMetrics,
        aiMetrics: getAiMetrics(),
      });
    }
  });
  app.use('/api/auth', auth.router);
  app.get('/api/matches', async (_req, res) => res.json(await listMatches(pool)));
  app.get('/api/matches/:id/scorecard', async (req, res) => {
    const cycle = parseCycle(req.query.cycle);
    const innings = parseInnings(req.query.innings);
    res.json(await readInningsScorecard(pool, String(req.params.id), cycle, innings));
  });
  app.get('/api/matches/:id/balls/page', async (req, res) => {
    const before = parseBefore(req.query.before);
    const limit = parseLimit(req.query.limit);
    res.json(await readBallsPage(pool, String(req.params.id), before, limit));
  });
  app.get('/api/matches/:id/balls', async (req, res) => {
    await streamBalls(pool, req, res, String(req.params.id), parseSince(req.query.since));
  });
  app.post('/api/matches/:id/simulate', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    SimulateInputSchema.parse(req.body);
    const result = await appendBall(pool, String(req.params.id), 'manual', config.ballIntervalMs);
    if (!result) throw new HttpError(503, 'No ball committed');
    wake();
    res.json({ ball: result.ball, scoreboard: result.scoreboard });
  });
  app.post('/api/matches/:id/predictions', auth.requireAuth, async (req, res) => {
    const prediction = await submitPrediction(pool, String(req.params.id), res.locals.user as User, req.body, req.header('X-Prediction-Cycle'));
    res.status(201).json({ prediction });
  });
  app.get('/api/matches/:id/predictions/me', auth.requireAuth, async (req, res) => {
    res.json({ predictions: await predictionHistory(pool, String(req.params.id), (res.locals.user as User).id) });
  });
  app.get('/api/matches/:id/leaderboard/me', auth.requireAuth, async (req, res) => {
    const cycle = parseCycle(req.query.cycle);
    res.json(await personalRank(pool, String(req.params.id), (res.locals.user as User).id, cycle));
  });
  app.get('/api/matches/:id/leaderboard', async (req, res) => {
    const cycle = parseCycle(req.query.cycle);
    res.json(await leaderboard(pool, String(req.params.id), cycle));
  });
  app.post('/api/matches/:id/chat', auth.requireAuth, async (req, res) => {
    const { text } = ChatInputSchema.parse(req.body);
    const matchId = String(req.params.id);
    await getMatch(pool, matchId);
    const message = await postChat(pool, config, matchId, res.locals.user as User, text, reserve);
    wake();
    res.status(201).json({ message });
  });
  app.get('/api/matches/:id/chat', async (req, res) => {
    await getMatch(pool, req.params.id);
    res.json({ messages: await readChat(pool, req.params.id, parseLimit(req.query.limit)) });
  });
  app.post('/api/matches/:id/ask', async (req, res) => {
    const { question } = AskInputSchema.parse(req.body);
    await getMatch(pool, req.params.id);
    if (answering >= 16) throw new HttpError(503, 'Ask the match is busy. Please try again.');
    answering++;
    try { res.json({ answer: await ask(pool, req.params.id, question, config) }); }
    finally { answering--; }
  });
  app.get('/api/matches/:id/summaries', async (req, res) => {
    const match = await getMatch(pool, req.params.id);
    const cycle = parseCycle(req.query.cycle) ?? match.match_cycle;
    const { rows } = await pool.query<{
      match_id: string; match_cycle: number; innings: 1 | 2; through_seq: string;
      summary_text: string; highlights_json: string[]; created_at: Date;
    }>(
      'SELECT * FROM innings_summaries WHERE match_id=$1 AND match_cycle=$2 ORDER BY innings',
      [match.id, cycle],
    );
    const summaries: Summary[] = rows.map((row) => ({
      matchId: row.match_id, matchCycle: row.match_cycle, innings: row.innings,
      throughSeq: sequence(row.through_seq), summaryText: row.summary_text,
      highlights: row.highlights_json, createdAt: row.created_at.toISOString(),
    }));
    res.json({ summaries });
  });
  app.get('/api/push/key', (_req, res) => res.json({ publicKey: config.vapidPublicKey ?? null }));
  app.get('/api/push/status', auth.requireAuth, async (req, res) => {
    const matchId = parseSingleQueryString(req.query.matchId, 'matchId');
    const endpoint = parseSingleQueryString(req.query.endpoint, 'endpoint');
    let parsedUrl: URL;
    try { parsedUrl = new URL(endpoint); } catch { throw new HttpError(400, 'Invalid endpoint'); }
    if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || parsedUrl.hash) {
      throw new HttpError(400, 'Invalid endpoint');
    }
    await getMatch(pool, matchId);
    const user = res.locals.user as User;
    const { rowCount } = await pool.query(
      `SELECT 1 FROM push_subscriptions
       WHERE user_id=$1 AND match_id=$2 AND endpoint=$3 AND revoked_at IS NULL
       LIMIT 1`,
      [user.id, matchId, endpoint],
    );
    res.json({ subscribed: Boolean(rowCount), matchId });
  });
  app.post('/api/push/subscribe', auth.requireAuth, async (req, res) => {
    if (!config.vapidPrivateKey) throw new HttpError(503, 'Push notifications are unavailable');
    const input = PushSubscribeInputSchema.parse(req.body);
    if (!isAllowedPushEndpoint(input.subscription.endpoint, config.pushAllowedHosts)) {
      throw new HttpError(400, 'Unsupported push endpoint');
    }
    await getMatch(pool, input.matchId);
    const user = res.locals.user as User;
    const status = await withTransaction(pool, async (client) => {
      const { endpoint, keys } = input.subscription;
      const parameters = [user.id, input.matchId, endpoint, keys.p256dh, keys.auth];
      const created = await client.query(
        `INSERT INTO push_subscriptions(user_id,match_id,endpoint,p256dh,auth)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (match_id,endpoint) DO NOTHING RETURNING id`,
        parameters,
      );
      if (created.rowCount) return 201;
      const renewed = await client.query(
        `UPDATE push_subscriptions SET p256dh=$4,auth=$5,revoked_at=NULL
         WHERE user_id=$1 AND match_id=$2 AND endpoint=$3 RETURNING id`,
        parameters,
      );
      if (!renewed.rowCount) throw new HttpError(403, 'Subscription belongs to another account');
      return 200;
    });
    res.status(status).json({ subscribed: true });
  });
  app.delete('/api/push/subscribe', auth.requireAuth, async (req, res) => {
    const input = PushUnsubscribeInputSchema.parse(req.body);
    await pool.query(
      'UPDATE push_subscriptions SET revoked_at=clock_timestamp() WHERE match_id=$1 AND endpoint=$2 AND user_id=$3',
      [input.matchId, input.endpoint, (res.locals.user as User).id],
    );
    res.sendStatus(204);
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Route not found' }));
  const webDirectory = resolve(process.cwd(), 'apps/web/dist');
  if (existsSync(webDirectory)) {
    app.use(express.static(webDirectory));
    app.get(/.*/, (_req, res) => res.sendFile(resolve(webDirectory, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}
