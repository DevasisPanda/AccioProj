import express from 'express';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ChatInputSchema, AskInputSchema, SimulateInputSchema, PushSubscribeInputSchema, PushUnsubscribeInputSchema, parseSince, parseLimit, parseCycle, type Summary, type User } from '@krikbuzz/contracts';
import { ask } from '@krikbuzz/ai';
import { withTransaction } from '@krikbuzz/db';
import type { AppConfig } from '../../../infra/config.js';
import { createAuth } from './auth/index.js';
import { errorHandler, HttpError } from './errors.js';
import { appendBall } from './matches/append.js';
import { getMatch, listMatches, readBalls, sequence } from './matches/read.js';
import { leaderboard, predictionHistory, submitPrediction } from './predictions/index.js';
import { makeLimiter, postChat, readChat } from './chat/index.js';

export function createApp(pool: Pool, config: AppConfig, redis: Redis | null, wake: () => void) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({limit:'32kb'}));
  app.use((_req,res,next) => {
    res.setHeader('X-Request-Id',randomUUID());
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' ws: wss:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
    next();
  });
  const auth = createAuth(pool,config.jwtSecret);
  const reserve = makeLimiter(redis);
  let answering = 0;
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/health', async (_req,res) => {
    try { await pool.query('SELECT 1'); res.json({status:'ok'}); }
    catch { res.status(503).json({status:'unavailable'}); }
  });
  app.use('/api/auth',auth.router);
  app.get('/api/matches',async (_req,res) => res.json(await listMatches(pool)));
  app.get('/api/matches/:id/balls',async (req,res) => {
    res.json({balls:await readBalls(pool,req.params.id,parseSince(req.query.since))});
  });
  app.post('/api/matches/:id/simulate',auth.requireAuth,auth.requireAdmin,async (req,res) => {
    SimulateInputSchema.parse(req.body);
    const result = await appendBall(pool,String(req.params.id),'manual',config.ballIntervalMs);
    if (!result) throw new HttpError(503,'No ball committed');
    wake();
    res.json({ball:result.ball,scoreboard:result.scoreboard});
  });
  app.post('/api/matches/:id/predictions',auth.requireAuth,async (req,res) => {
    const prediction = await submitPrediction(pool,String(req.params.id),res.locals.user as User,req.body,req.header('X-Prediction-Cycle'));
    res.status(201).json({prediction});
  });
  app.get('/api/matches/:id/predictions/me',auth.requireAuth,async (req,res) => {
    res.json({predictions:await predictionHistory(pool,String(req.params.id),(res.locals.user as User).id)});
  });
  app.get('/api/matches/:id/leaderboard',async (req,res) => res.json(await leaderboard(pool,req.params.id)));
  app.post('/api/matches/:id/chat',auth.requireAuth,async (req,res) => {
    const {text} = ChatInputSchema.parse(req.body);
    const matchId = String(req.params.id);
    await getMatch(pool,matchId);
    const message = await postChat(pool,config,matchId,res.locals.user as User,text,reserve);
    wake();
    res.status(201).json({message});
  });
  app.get('/api/matches/:id/chat',async (req,res) => {
    await getMatch(pool,req.params.id);
    res.json({messages:await readChat(pool,req.params.id,parseLimit(req.query.limit))});
  });
  app.post('/api/matches/:id/ask',async (req,res) => {
    const {question} = AskInputSchema.parse(req.body);
    await getMatch(pool,req.params.id);
    if (answering >= 16) throw new HttpError(503,'Ask the match is busy. Please try again.');
    answering++;
    try { res.json({answer:await ask(pool,req.params.id,question,config)}); }
    finally { answering--; }
  });
  app.get('/api/matches/:id/summaries',async (req,res) => {
    const match = await getMatch(pool,req.params.id);
    const cycle = parseCycle(req.query.cycle) ?? match.match_cycle;
    const {rows} = await pool.query<{match_id:string;match_cycle:number; innings:1|2;through_seq:string;summary_text:string;highlights_json:string[];created_at:Date}>(
      'SELECT * FROM innings_summaries WHERE match_id=$1 AND match_cycle=$2 ORDER BY innings',[match.id,cycle]);
    const summaries: Summary[] = rows.map(row => ({matchId:row.match_id,matchCycle:row.match_cycle,innings:row.innings,throughSeq:sequence(row.through_seq),summaryText:row.summary_text,highlights:row.highlights_json,createdAt:row.created_at.toISOString()}));
    res.json({summaries});
  });
  app.get('/api/push/key',(_req,res) => res.json({publicKey:config.vapidPublicKey ?? null}));
  app.post('/api/push/subscribe',auth.requireAuth,async (req,res) => {
    if (!config.vapidPrivateKey) throw new HttpError(503,'Push notifications are unavailable');
    const input = PushSubscribeInputSchema.parse(req.body);
    const url = new URL(input.subscription.endpoint);
    if (!config.pushAllowedHosts.includes(url.hostname) || (url.port && url.port !== '443')) throw new HttpError(400,'Unsupported push endpoint');
    await getMatch(pool,input.matchId);
    const user = res.locals.user as User;
    const status = await withTransaction(pool, async client => {
      const { endpoint, keys } = input.subscription;
      const parameters = [user.id, input.matchId, endpoint, keys.p256dh, keys.auth];
      const created = await client.query(
        `INSERT INTO push_subscriptions(user_id,match_id,endpoint,p256dh,auth)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (match_id,endpoint) DO NOTHING RETURNING id`, parameters);
      if (created.rowCount) return 201;
      const renewed = await client.query(
        `UPDATE push_subscriptions SET p256dh=$4,auth=$5,revoked_at=NULL
         WHERE user_id=$1 AND match_id=$2 AND endpoint=$3 RETURNING id`, parameters);
      if (!renewed.rowCount) throw new HttpError(403,'Subscription belongs to another account');
      return 200;
    });
    res.status(status).json({subscribed:true});
  });
  app.delete('/api/push/subscribe',auth.requireAuth,async (req,res) => {
    const input = PushUnsubscribeInputSchema.parse(req.body);
    await pool.query('UPDATE push_subscriptions SET revoked_at=clock_timestamp() WHERE match_id=$1 AND endpoint=$2 AND user_id=$3',[input.matchId,input.endpoint,(res.locals.user as User).id]);
    res.sendStatus(204);
  });
  app.use('/api',(_req,res)=>res.status(404).json({error:'Route not found'}));
  const webDirectory = resolve(process.cwd(),'apps/web/dist');
  if (existsSync(webDirectory)) {
    app.use(express.static(webDirectory));
    app.get(/.*/,(_req,res)=>res.sendFile(resolve(webDirectory,'index.html')));
  }
  app.use(errorHandler);
  return app;
}
