import { Agent } from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import type { Pool } from 'pg';
import webpush from 'web-push';
import type { AppConfig } from '../../../../infra/config.js';

interface PushRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface PushStatus {
  is_wicket: boolean;
  dismissed_batter: string | null;
  score_after: { battingTeam: string; runs: number; wickets: number };
  created_at: Date;
}

export interface PushAddress {
  address: string;
  family: number;
}

export interface ValidatedPushAddress {
  address: string;
  family: 4 | 6;
}

export interface SendWicketPushOptions {
  lookup?: (hostname: string) => Promise<ReadonlyArray<PushAddress>>;
  send?: (
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: webpush.RequestOptions,
  ) => Promise<unknown>;
  now?: () => number;
  concurrency?: number;
}

export class PermanentPushEndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentPushEndpointError';
  }
}

export class RetryablePushError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'RetryablePushError';
  }
}

// Keep IPv4 and IPv6 BlockLists separate: in Node 22, adding ::ffff:0:0/96 to a shared
// BlockList causes check(publicIpv4, 'ipv4') to match IPv4-mapped IPv6 and reject public IPv4.
const privateIpv4 = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  privateIpv4.addSubnet(address, bits, 'ipv4');
}

const privateIpv6 = new BlockList();
for (const [address, bits] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  privateIpv6.addSubnet(address, bits, 'ipv6');
}

function parseIpv6Groups(address: string): number[] | null {
  const halves = address.split('::');
  if (halves.length > 2) return null;

  const parseSegmentList = (segment: string): number[] | null => {
    if (!segment) return [];
    const parts = segment.split(':');
    const groups: number[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part.includes('.')) {
        if (i !== parts.length - 1 || isIP(part) !== 4) return null;
        const octets = part.split('.').map(Number);
        groups.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
        groups.push(parseInt(part, 16));
      }
    }
    return groups;
  };

  if (halves.length === 1) {
    const groups = parseSegmentList(halves[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(halves[0]!);
  const right = parseSegmentList(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function extractMappedIpv4(address: string): string | null {
  const groups = parseIpv6Groups(address);
  if (!groups) return null;
  const isMapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (!isMapped) return null;
  const high = groups[6]!;
  const low = groups[7]!;
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

export function isBlockedIp(address: string, family: 4 | 6): boolean {
  if (!address || address.includes('%')) return true;
  const detectedFamily = isIP(address);
  if (detectedFamily !== family) return true;

  if (family === 4) {
    return privateIpv4.check(address, 'ipv4');
  }

  const mappedIpv4 = extractMappedIpv4(address);
  if (mappedIpv4 !== null) {
    return privateIpv4.check(mappedIpv4, 'ipv4');
  }

  return privateIpv6.check(address, 'ipv6');
}

export function validatePushEndpointUrl(endpoint: string, allowedHosts: ReadonlyArray<string>): URL {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new PermanentPushEndpointError('Unapproved push endpoint');
  }
  const hostname = url.hostname.toLowerCase();
  const bareHost = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
  const normalizedAllowed = allowedHosts.map((host) => host.toLowerCase());
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== '443') ||
    hostname.startsWith('[') ||
    hostname.endsWith(']') ||
    isIP(bareHost) !== 0 ||
    !normalizedAllowed.includes(hostname)
  ) {
    throw new PermanentPushEndpointError('Unapproved push endpoint');
  }
  return url;
}

export function validatePushAddressList(
  addresses: ReadonlyArray<PushAddress>,
): ValidatedPushAddress {
  if (!addresses.length) {
    throw new PermanentPushEndpointError('Non-public push destination');
  }
  let selected: ValidatedPushAddress | null = null;
  for (const entry of addresses) {
    if (entry.family !== 4 && entry.family !== 6) {
      throw new PermanentPushEndpointError('Non-public push destination');
    }
    if (isBlockedIp(entry.address, entry.family)) {
      throw new PermanentPushEndpointError('Non-public push destination');
    }
    if (!selected) {
      selected = { address: entry.address, family: entry.family };
    }
  }
  if (!selected) {
    throw new PermanentPushEndpointError('Non-public push destination');
  }
  return selected;
}

function parseRetryAfterSeconds(error: unknown, nowMs: number): number | null {
  if (typeof error !== 'object' || error === null || !('headers' in error)) return null;
  const headers = (error as { headers?: Record<string, string | string[] | undefined> }).headers;
  if (!headers) return null;
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === 'retry-after');
  if (!entry) return null;
  const raw = Array.isArray(entry[1]) ? entry[1][0] : entry[1];
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isSafeInteger(seconds) ? Math.min(60, Math.max(1, seconds)) : null;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return null;
  const seconds = Math.ceil((timestamp - nowMs) / 1000);
  return Math.min(60, Math.max(1, seconds));
}

async function pinnedAgent(
  endpoint: string,
  allowedHosts: ReadonlyArray<string>,
  resolver: (hostname: string) => Promise<ReadonlyArray<PushAddress>>,
): Promise<Agent> {
  const url = validatePushEndpointUrl(endpoint, allowedHosts);
  const addresses = await resolver(url.hostname);
  const address = validatePushAddressList(addresses);
  // Keep the approved DNS answer attached to this HTTPS request. TLS still verifies the original hostname.
  const pinnedLookup = ((_hostname, options, callback) => {
    if (options.all) callback(null, [address] as never, undefined as never);
    else callback(null, address.address, address.family);
  }) as LookupFunction;
  return new Agent({ lookup: pinnedLookup });
}

const PUSH_FRESHNESS_MS = 60_000;
const DEFAULT_CONCURRENCY = 4;

export async function sendWicketPush(
  pool: Pool,
  config: AppConfig,
  matchId: string,
  seq: number,
  options: SendWicketPushOptions = {},
): Promise<void> {
  if (!config.vapidPublicKey || !config.vapidPrivateKey || !config.vapidSubject) return;
  const now = options.now ?? Date.now;
  const resolver = options.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true }));
  const sender = options.send ?? webpush.sendNotification;
  const concurrency = Math.max(1, Math.min(16, options.concurrency ?? DEFAULT_CONCURRENCY));

  const { rows: balls } = await pool.query<PushStatus>(
    'SELECT is_wicket,dismissed_batter,score_after,created_at FROM balls WHERE match_id=$1 AND seq=$2',
    [matchId, seq],
  );
  const ball = balls[0];
  if (!ball?.is_wicket || now() - ball.created_at.getTime() > PUSH_FRESHNESS_MS) return;

  const { rows } = await pool.query<PushRow>(
    'SELECT id,endpoint,p256dh,auth FROM push_subscriptions WHERE match_id=$1 AND revoked_at IS NULL AND created_at<=$2',
    [matchId, ball.created_at],
  );
  if (!rows.length) return;

  const payload = JSON.stringify({
    title: 'Wicket!',
    body: `${ball.dismissed_batter ?? 'Batter'} is out. ${ball.score_after.battingTeam} ${ball.score_after.runs}/${ball.score_after.wickets}`,
    tag: `wicket-${matchId}-${seq}`,
    matchId,
    seq,
    url: '/',
  });

  let nextIndex = 0;
  let retry = false;
  let maxRetryAfter: number | null = null;
  let expired = false;

  const deliverOne = async (subscription: PushRow): Promise<void> => {
    if (expired || now() - ball.created_at.getTime() > PUSH_FRESHNESS_MS) {
      expired = true;
      return;
    }

    await pool.query(
      `INSERT INTO push_deliveries(subscription_id,match_id,seq,state,attempts)
       VALUES($1,$2,$3,'pending',0) ON CONFLICT DO NOTHING`,
      [subscription.id, matchId, seq],
    );
    const claimed = await pool.query(
      `UPDATE push_deliveries SET state='running',attempts=attempts+1,updated_at=clock_timestamp()
       WHERE subscription_id=$1 AND match_id=$2 AND seq=$3
         AND (state='pending' OR (state='running' AND updated_at<clock_timestamp()-interval '20 seconds'))
         AND attempts<3
       AND EXISTS (SELECT 1 FROM push_subscriptions WHERE id=$1 AND revoked_at IS NULL) RETURNING subscription_id`,
      [subscription.id, matchId, seq],
    );
    if (!claimed.rowCount) return;

    if (now() - ball.created_at.getTime() > PUSH_FRESHNESS_MS) {
      expired = true;
      await pool.query(
        `UPDATE push_deliveries SET state='failed',updated_at=clock_timestamp()
         WHERE subscription_id=$1 AND match_id=$2 AND seq=$3`,
        [subscription.id, matchId, seq],
      );
      return;
    }

    let agent: Agent | undefined;
    let nextState = 'completed';
    let permanent = false;
    try {
      agent = await pinnedAgent(subscription.endpoint, config.pushAllowedHosts, resolver);
      await sender(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        payload,
        {
          TTL: 60,
          timeout: 3000,
          agent,
          vapidDetails: {
            subject: config.vapidSubject!,
            publicKey: config.vapidPublicKey!,
            privateKey: config.vapidPrivateKey!,
          },
        },
      );
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      permanent = error instanceof PermanentPushEndpointError || status === 404 || status === 410;
      nextState = permanent ? 'failed' : 'pending';
      if (!permanent) {
        retry = true;
        const retryAfter = parseRetryAfterSeconds(error, now());
        if (retryAfter !== null) {
          maxRetryAfter = maxRetryAfter === null ? retryAfter : Math.max(maxRetryAfter, retryAfter);
        }
      }
    } finally {
      agent?.destroy();
    }

    await pool.query(
      `UPDATE push_deliveries SET state=CASE WHEN attempts>=3 AND $4='pending' THEN 'failed' ELSE $4 END,updated_at=clock_timestamp()
       WHERE subscription_id=$1 AND match_id=$2 AND seq=$3`,
      [subscription.id, matchId, seq, nextState],
    );
    if (permanent) {
      await pool.query('UPDATE push_subscriptions SET revoked_at=clock_timestamp() WHERE id=$1', [subscription.id]);
    }
  };

  const workerCount = Math.min(concurrency, rows.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!expired) {
        const index = nextIndex++;
        if (index >= rows.length) break;
        await deliverOne(rows[index]!);
      }
    }),
  );

  if (retry && !expired && now() - ball.created_at.getTime() <= PUSH_FRESHNESS_MS) {
    throw new RetryablePushError('Retryable push delivery', maxRetryAfter);
  }
}
