import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type { AppConfig } from '../../infra/config.js';
import {
  isBlockedIp,
  PermanentPushEndpointError,
  RetryablePushError,
  sendWicketPush,
  validatePushAddressList,
  validatePushEndpointUrl,
} from '../../apps/worker/src/jobs/push.js';

const baseConfig: AppConfig = {
  nodeEnv: 'test',
  port: 3000,
  instanceId: 'test-1',
  publicOrigin: 'http://localhost:8080',
  databaseUrl: 'postgres://user:pass@localhost:5432/krikbuzz_test',
  redisEnabled: false,
  jwtSecret: 'a-very-long-test-secret-with-plenty-entropy-123456',
  enableSimulator: false,
  ballIntervalMs: 2000,
  llmMode: 'degraded',
  vapidPublicKey: 'BPtestPublicKey1234567890_abcdef',
  vapidPrivateKey: 'testPrivateKey1234567890_abcdef',
  vapidSubject: 'mailto:ops@example.test',
  pushAllowedHosts: ['fcm.googleapis.com', 'updates.push.services.mozilla.com'],
  scaleMode: false,
  trustProxy: false,
  exposeInstanceId: false,
  aiDailyBudget: 5000,
  aiMinuteBudget: 60,
};

interface FakeSub {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface MockState {
  ballCreatedAt: Date;
  subs: FakeSub[];
  revokedIds: string[];
  deliveries: Map<string, { state: string; attempts: number }>;
  updates: Array<{ id: string; state: string }>;
}

function makeMockPool(state: MockState): Pool {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized.startsWith('SELECT is_wicket,dismissed_batter,score_after,created_at FROM balls')) {
      return {
        rowCount: 1,
        rows: [{
          is_wicket: true,
          dismissed_batter: 'Virat Kohli',
          score_after: { battingTeam: 'India', runs: 42, wickets: 1 },
          created_at: state.ballCreatedAt,
        }],
      };
    }
    if (normalized.startsWith('SELECT id,endpoint,p256dh,auth FROM push_subscriptions')) {
      return { rowCount: state.subs.length, rows: state.subs };
    }
    if (normalized.startsWith('INSERT INTO push_deliveries')) {
      const id = String(params[0]);
      if (!state.deliveries.has(id)) {
        state.deliveries.set(id, { state: 'pending', attempts: 0 });
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    }
    if (normalized.startsWith("UPDATE push_deliveries SET state='running'")) {
      const id = String(params[0]);
      const entry = state.deliveries.get(id);
      if (!entry || entry.state !== 'pending' || entry.attempts >= 3 || state.revokedIds.includes(id)) {
        return { rowCount: 0, rows: [] };
      }
      entry.state = 'running';
      entry.attempts += 1;
      return { rowCount: 1, rows: [{ subscription_id: id }] };
    }
    if (normalized.startsWith('UPDATE push_deliveries SET state=')) {
      const id = String(params[0]);
      const nextState = params[3] === undefined ? 'failed' : String(params[3]);
      const entry = state.deliveries.get(id);
      if (entry) {
        entry.state = entry.attempts >= 3 && nextState === 'pending' ? 'failed' : nextState;
      }
      state.updates.push({ id, state: entry?.state ?? nextState });
      return { rowCount: 1, rows: [] };
    }
    if (normalized.startsWith('UPDATE push_subscriptions SET revoked_at=')) {
      const id = String(params[0]);
      state.revokedIds.push(id);
      return { rowCount: 1, rows: [] };
    }
    throw new Error(`Unexpected query: ${normalized}`);
  });
  return { query } as unknown as Pool;
}

function makeSub(id: string, endpoint = `https://fcm.googleapis.com/fcm/send/${id}`): FakeSub {
  return { id, endpoint, p256dh: `p256dh-${id}`, auth: `auth-${id}` };
}

describe('BONUS-2 BUG-07 push SSRF IP validation', () => {
  it('allows public IPv4 and public IPv6 addresses', () => {
    expect(isBlockedIp('142.250.190.46', 4)).toBe(false);
    expect(isBlockedIp('8.8.8.8', 4)).toBe(false);
    expect(isBlockedIp('1.1.1.1', 4)).toBe(false);
    expect(isBlockedIp('2001:4860:4860::8888', 6)).toBe(false);
    expect(isBlockedIp('2606:4700:4700::1111', 6)).toBe(false);
  });

  it('allows public IPv4-mapped IPv6 addresses', () => {
    expect(isBlockedIp('::ffff:8.8.8.8', 6)).toBe(false);
    expect(isBlockedIp('::ffff:0808:0808', 6)).toBe(false);
  });

  it('blocks private, loopback, link-local, CGNAT, multicast, reserved IPv4', () => {
    for (const ip of [
      '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254',
      '172.16.0.1', '192.0.0.1', '192.0.2.1', '192.168.1.10', '198.18.0.1',
      '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1',
    ]) {
      expect(isBlockedIp(ip, 4), `expected ${ip} blocked`).toBe(true);
    }
  });

  it('blocks private, loopback, link-local, NAT64, multicast, zone-scoped IPv6 and mapped private IPv4', () => {
    for (const ip of [
      '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1',
      '64:ff9b::127.0.0.1', '64:ff9b:1::1', '100::1', '2001:db8::1',
      '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254',
      '::ffff:172.16.0.1', '::ffff:192.168.1.1',
      '::ffff:7f00:0001', '::ffff:a9fe:a9fe', '::ffff:0a00:0001',
      'fe80::1%eth0',
    ]) {
      expect(isBlockedIp(ip, 6), `expected ${ip} blocked`).toBe(true);
    }
  });

  it('rejects family mismatches and invalid addresses', () => {
    expect(isBlockedIp('8.8.8.8', 6)).toBe(true);
    expect(isBlockedIp('2001:4860:4860::8888', 4)).toBe(true);
    expect(isBlockedIp('not-an-ip', 4)).toBe(true);
  });

  it('rejects non-HTTPS, credentials, fragments, non-443 ports, IP literals, and unapproved hosts', () => {
    const allowed = ['fcm.googleapis.com'];
    expect(validatePushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc', allowed).hostname).toBe('fcm.googleapis.com');
    expect(validatePushEndpointUrl('https://fcm.googleapis.com:443/fcm/send/abc', allowed).hostname).toBe('fcm.googleapis.com');
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://user:pass@fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com/fcm/send/abc#frag',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://142.250.190.46/fcm/send/abc',
      'https://[::1]/fcm/send/abc',
      'https://[2001:4860:4860::8888]/fcm/send/abc',
      'https://evil.example.com/fcm/send/abc',
      'https://fcm.googleapis.com.evil.com/fcm/send/abc',
    ]) {
      expect(() => validatePushEndpointUrl(bad, allowed), bad).toThrow(PermanentPushEndpointError);
    }
  });

  it('rejects empty and mixed public+private DNS answers', () => {
    expect(() => validatePushAddressList([])).toThrow(PermanentPushEndpointError);
    expect(() =>
      validatePushAddressList([
        { address: '142.250.190.46', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]),
    ).toThrow(PermanentPushEndpointError);
    expect(() =>
      validatePushAddressList([
        { address: '2001:4860:4860::8888', family: 6 },
        { address: '::ffff:169.254.169.254', family: 6 },
      ]),
    ).toThrow(PermanentPushEndpointError);
    expect(validatePushAddressList([{ address: '142.250.190.46', family: 4 }])).toEqual({
      address: '142.250.190.46',
      family: 4,
    });
  });
});

describe('BONUS-2 BUG-07 sendWicketPush delivery semantics', () => {
  it('delivers to public IPv4 and public IPv6 destinations without revocation', async () => {
    const baseTime = 1_700_000_000_000;
    const state: MockState = {
      ballCreatedAt: new Date(baseTime - 1000),
      subs: [makeSub('v4'), makeSub('v6', 'https://updates.push.services.mozilla.com/wpush/v2/v6')],
      revokedIds: [],
      deliveries: new Map(),
      updates: [],
    };
    const send = vi.fn(async () => ({}));
    const lookup = vi.fn(async (host: string) =>
      host === 'fcm.googleapis.com'
        ? [{ address: '142.250.190.46', family: 4 }]
        : [{ address: '2606:4700:4700::1111', family: 6 }],
    );

    await sendWicketPush(makeMockPool(state), baseConfig, 'demo', 12, {
      now: () => baseTime,
      lookup,
      send,
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(state.revokedIds).toEqual([]);
    expect(state.deliveries.get('v4')?.state).toBe('completed');
    expect(state.deliveries.get('v6')?.state).toBe('completed');
  });

  it('revokes subscription on mixed public+private DNS and on 404/410 responses', async () => {
    const baseTime = 1_700_000_000_000;
    const state: MockState = {
      ballCreatedAt: new Date(baseTime - 1000),
      subs: [makeSub('mixed'), makeSub('gone404'), makeSub('gone410')],
      revokedIds: [],
      deliveries: new Map(),
      updates: [],
    };
    const lookup = vi.fn(async (_host: string) => [{ address: '142.250.190.46', family: 4 }]);
    const send = vi.fn(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith('gone404')) throw Object.assign(new Error('Not Found'), { statusCode: 404 });
      if (sub.endpoint.endsWith('gone410')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
      return {};
    });

    const pool = makeMockPool(state);
    await sendWicketPush(pool, baseConfig, 'demo', 12, {
      now: () => baseTime,
      lookup: async (host) => {
        if (lookup.mock.calls.length === 0) {
          lookup(host);
          return [{ address: '142.250.190.46', family: 4 }, { address: '10.0.0.5', family: 4 }];
        }
        return lookup(host);
      },
      send,
      concurrency: 1,
    });

    expect(state.revokedIds.sort()).toEqual(['gone404', 'gone410', 'mixed']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(state.deliveries.get('mixed')?.state).toBe('failed');
    expect(state.deliveries.get('gone404')?.state).toBe('failed');
    expect(state.deliveries.get('gone410')?.state).toBe('failed');
  });

  it('does NOT revoke subscription on transient DNS errors and retries cleanly', async () => {
    const baseTime = 1_700_000_000_000;
    const state: MockState = {
      ballCreatedAt: new Date(baseTime - 1000),
      subs: [makeSub('dns-tmp')],
      revokedIds: [],
      deliveries: new Map(),
      updates: [],
    };
    const send = vi.fn(async () => ({}));

    await expect(
      sendWicketPush(makeMockPool(state), baseConfig, 'demo', 12, {
        now: () => baseTime,
        lookup: async () => {
          throw Object.assign(new Error('Temporary failure in name resolution'), { code: 'EAI_AGAIN' });
        },
        send,
      }),
    ).rejects.toThrow(RetryablePushError);

    expect(send).not.toHaveBeenCalled();
    expect(state.revokedIds).toEqual([]);
    expect(state.deliveries.get('dns-tmp')?.state).toBe('pending');
  });

  it('propagates bounded Retry-After on HTTP 429 without revoking', async () => {
    const baseTime = 1_700_000_000_000;
    const state: MockState = {
      ballCreatedAt: new Date(baseTime - 1000),
      subs: [makeSub('rate-limited')],
      revokedIds: [],
      deliveries: new Map(),
      updates: [],
    };
    const error = Object.assign(new Error('Too many requests'), {
      statusCode: 429,
      headers: { 'Retry-After': '17' },
    });

    await expect(
      sendWicketPush(makeMockPool(state), baseConfig, 'demo', 12, {
        now: () => baseTime,
        lookup: async () => [{ address: '142.250.190.46', family: 4 }],
        send: async () => { throw error; },
      }),
    ).rejects.toMatchObject({ name: 'RetryablePushError', retryAfterSeconds: 17 });

    expect(state.revokedIds).toEqual([]);
    expect(state.deliveries.get('rate-limited')?.state).toBe('pending');
  });

  it('checks the 60s freshness window inside the loop and stops sending stale alerts', async () => {
    const baseTime = 1_700_000_000_000;
    let currentTime = baseTime;
    const state: MockState = {
      ballCreatedAt: new Date(baseTime - 59_500),
      subs: [makeSub('s1'), makeSub('s2')],
      revokedIds: [],
      deliveries: new Map(),
      updates: [],
    };
    const send = vi.fn(async () => {
      currentTime = baseTime + 1_000; // Crosses 60s freshness window before second subscription.
      return {};
    });

    await sendWicketPush(makeMockPool(state), baseConfig, 'demo', 12, {
      now: () => currentTime,
      lookup: async () => [{ address: '142.250.190.46', family: 4 }],
      send,
      concurrency: 1,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(state.deliveries.has('s2')).toBe(false);
  });

  it('skips duplicate deliveries already claimed or completed', async () => {
    const baseTime = 1_700_000_000_000;
    const state: MockState = {
      ballCreatedAt: new Date(baseTime - 1000),
      subs: [makeSub('already-done')],
      revokedIds: [],
      deliveries: new Map([['already-done', { state: 'completed', attempts: 1 }]]),
      updates: [],
    };
    const send = vi.fn(async () => ({}));

    await sendWicketPush(makeMockPool(state), baseConfig, 'demo', 12, {
      now: () => baseTime,
      lookup: async () => [{ address: '142.250.190.46', family: 4 }],
      send,
    });

    expect(send).not.toHaveBeenCalled();
  });

  it('caps in-flight sends to configured concurrency', async () => {
    const baseTime = 1_700_000_000_000;
    const state: MockState = {
      ballCreatedAt: new Date(baseTime - 1000),
      subs: Array.from({ length: 10 }, (_, idx) => makeSub(`sub-${idx}`)),
      revokedIds: [],
      deliveries: new Map(),
      updates: [],
    };
    let inFlight = 0;
    let peak = 0;
    const send = vi.fn(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return {};
    });

    await sendWicketPush(makeMockPool(state), baseConfig, 'demo', 12, {
      now: () => baseTime,
      lookup: async () => [{ address: '142.250.190.46', family: 4 }],
      send,
      concurrency: 4,
    });

    expect(send).toHaveBeenCalledTimes(10);
    expect(peak).toBeLessThanOrEqual(4);
  });
});
