import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { jsonObject, request, startListener, type Listener } from './harness.js';
import { withMatchFixture } from '../integration/match-fixture.js';

async function registerFan(listener: Listener): Promise<string> {
  const result = await request(listener, '/api/auth/signup', 'POST', {
    email: `contract-${randomUUID()}@example.invalid`, password: 'Synthetic contract password 47', name: 'Test fan',
  });
  expect(result.status).toBe(201);
  const token = jsonObject(result.body).token;
  if (typeof token !== 'string') throw new Error('Signup did not produce a bearer');
  return token;
}

it('HTTP-3 X04 X05 creates, renews and revokes a push subscription only for its owner', async () => {
  await withMatchFixture(async (pool, matchId) => {
    // The fixture has no scheduled ticks, a reserved .invalid host and no actionable push keys.
    const listener = await startListener(false, { syntheticPush: true });
    try {
      const [owner, otherFan] = await Promise.all([registerFan(listener), registerFan(listener)]);
      const endpoint = `https://push.example.invalid/fixture/${randomUUID()}`;
      const subscription = { endpoint, keys: { p256dh: 'synthetic-key', auth: 'synthetic-auth' } };
      const route = '/api/push/subscribe';
      const first = await request(listener, route, 'POST', { matchId, subscription }, owner);
      expect(first.status).toBe(201);
      expect(first.body).toEqual({ subscribed: true });
      const renewal = await request(listener, route, 'POST', { matchId, subscription }, owner);
      expect(renewal.status).toBe(200);
      expect(renewal.body).toEqual({ subscribed: true });
      const wrongOwner = await request(listener, route, 'POST', { matchId, subscription }, otherFan);
      expect(wrongOwner.status).toBe(403);
      expect((await request(listener, route, 'DELETE', { matchId, endpoint }, otherFan)).status).toBe(204);
      const revokedAt = async () => (await pool.query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM push_subscriptions WHERE match_id=$1 AND endpoint=$2', [matchId, endpoint],
      )).rows[0].revoked_at;
      expect(await revokedAt()).toBeNull();
      expect((await request(listener, route, 'DELETE', { matchId, endpoint }, owner)).status).toBe(204);
      expect(await revokedAt()).toBeInstanceOf(Date);
    } finally { await listener.close(); }
  });
}, 35_000);
