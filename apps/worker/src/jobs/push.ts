import { Agent } from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import type { Pool } from 'pg';
import webpush from 'web-push';
import type { AppConfig } from '../../../../infra/config.js';

interface PushRow {
  id: string; endpoint: string; p256dh: string; auth: string;
}

const privateAddresses = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4],
] as const) privateAddresses.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['::ffff:0:0', 96]] as const) {
  privateAddresses.addSubnet(address, bits, 'ipv6');
}

async function pinnedAgent(endpoint: string, allowedHosts: string[]): Promise<Agent> {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')
    || isIP(url.hostname) || !allowedHosts.includes(url.hostname)) throw new Error('Unapproved push endpoint');
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address, family }) => privateAddresses.check(address, family === 6 ? 'ipv6' : 'ipv4'))) {
    throw new Error('Non-public push destination');
  }
  // Keep the approved DNS answer attached to this HTTPS request. TLS still verifies the original hostname.
  const address = addresses[0]!;
  const pinnedLookup = ((_hostname, options, callback) => {
    if (options.all) callback(null, [address] as never, undefined as never);
    else callback(null, address.address, address.family);
  }) as LookupFunction;
  return new Agent({ lookup: pinnedLookup });
}

interface PushStatus {
  is_wicket: boolean; dismissed_batter: string | null; score_after: { battingTeam: string; runs: number; wickets: number };
  created_at: Date;
}
export async function sendWicketPush(pool: Pool, config: AppConfig, matchId: string, seq: number): Promise<void> {
  if (!config.vapidPublicKey || !config.vapidPrivateKey || !config.vapidSubject) return;
  const { rows: balls } = await pool.query<PushStatus>(
    'SELECT is_wicket,dismissed_batter,score_after,created_at FROM balls WHERE match_id=$1 AND seq=$2', [matchId, seq]);
  const ball = balls[0];
  if (!ball?.is_wicket || Date.now() - ball.created_at.getTime() > 60_000) return;
  const { rows } = await pool.query<PushRow>(
    'SELECT id,endpoint,p256dh,auth FROM push_subscriptions WHERE match_id=$1 AND revoked_at IS NULL AND created_at<=$2',
    [matchId, ball.created_at]);
  const payload = JSON.stringify({
    title: 'Wicket!',
    body: `${ball.dismissed_batter ?? 'Batter'} is out. ${ball.score_after.battingTeam} ${ball.score_after.runs}/${ball.score_after.wickets}`,
    tag: `wicket-${matchId}-${seq}`, matchId, seq, url: '/',
  });
  let retry = false;
  for (const subscription of rows) {
    const result = await pool.query(
      `INSERT INTO push_deliveries(subscription_id,match_id,seq,state,attempts)
       VALUES($1,$2,$3,'pending',0) ON CONFLICT DO NOTHING`, [subscription.id, matchId, seq]);
    void result;
    const claimed = await pool.query(
      `UPDATE push_deliveries SET state='running',attempts=attempts+1,updated_at=clock_timestamp()
       WHERE subscription_id=$1 AND match_id=$2 AND seq=$3
         AND (state='pending' OR (state='running' AND updated_at<clock_timestamp()-interval '20 seconds'))
         AND attempts<3
       AND EXISTS (SELECT 1 FROM push_subscriptions WHERE id=$1 AND revoked_at IS NULL) RETURNING subscription_id`,
      [subscription.id, matchId, seq]);
    if (!claimed.rowCount) continue;
    let agent: Agent | undefined;
    let nextState = 'completed';
    let permanent = false;
    try {
      agent = await pinnedAgent(subscription.endpoint, config.pushAllowedHosts);
      await webpush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, payload, {
        TTL: 60, timeout: 3000, agent,
        vapidDetails: { subject: config.vapidSubject, publicKey: config.vapidPublicKey, privateKey: config.vapidPrivateKey },
      });
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      permanent = !agent || status === 404 || status === 410;
      nextState = permanent ? 'failed' : 'pending';
      retry ||= !permanent;
    } finally {
      agent?.destroy();
    }
    await pool.query(`UPDATE push_deliveries SET state=CASE WHEN attempts>=3 AND $4='pending' THEN 'failed' ELSE $4 END,updated_at=clock_timestamp()
      WHERE subscription_id=$1 AND match_id=$2 AND seq=$3`, [subscription.id, matchId, seq, nextState]);
    if (permanent) await pool.query('UPDATE push_subscriptions SET revoked_at=clock_timestamp() WHERE id=$1', [subscription.id]);
  }
  if (retry) throw new Error('Retryable push delivery');
}
