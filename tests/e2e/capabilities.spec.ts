import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { startListener, loginAdmin, request, type Listener } from '../contract/harness.js';

let listener: Listener;
test.beforeAll(async () => {
  listener = await startListener(false, { syntheticPush: true });
  const token = await loginAdmin(listener);
  const response = await request(listener, '/api/matches/demo/simulate', 'POST', {}, token);
  expect(response.status).toBe(200);
});
test.afterAll(async () => { await listener?.close(); });

async function openDemo(page: Page) {
  await page.goto(listener.origin + '/?tab=ask');
  await expect(page.getByRole('region', { name: 'Live scoreboard' }).getByText('Live', { exact: true })).toBeVisible();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
}

async function signUp(page: Page) {
  await page.getByRole('button', { name: 'Log in' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Sign up' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Alert tester');
  await dialog.getByLabel('Email', { exact: true }).fill(`alert-${randomUUID()}@example.invalid`);
  await dialog.locator('input[type=password]').fill('Local test password 37');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
}

test('BONUS-3 transcript remains editable, cancellation ignores stale results, and readback tracks one answer', async ({ page }) => {
  await page.addInitScript(() => {
    class Recognition {
      onresult?: (result: unknown) => void;
      onend?: () => void;
      start() {
        Object.assign(window, { finishRecognition: (transcript: string) => {
          this.onresult?.({ results: [[{ transcript }]] });
          this.onend?.();
        } });
      }
      abort() { document.body.dataset.recognition = 'aborted'; this.onend?.(); }
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: Recognition });
    Object.defineProperty(window, 'speechSynthesis', { value: {
      speak(message: { text: string }) { document.body.dataset.spoken = message.text; },
      cancel() { delete document.body.dataset.spoken; },
    } });
  });
  await openDemo(page);
  const input = page.getByLabel('Your question');
  const dictate = page.getByRole('button', { name: 'Dictate question' });
  const emit = (value: string) => page.evaluate(text => {
    (window as Window & { finishRecognition?: (transcript: string) => void }).finishRecognition?.(text);
  }, value);
  const sent: string[] = [];
  page.on('request', req => { if (req.url().endsWith('/demo/ask')) sent.push(req.postDataJSON().question); });
  await input.fill('Keep this draft');
  await dictate.click();
  await page.getByRole('button', { name: 'Stop listening' }).click();
  await emit('Cancelled result');
  await expect(input).toHaveValue('Keep this draft');
  await dictate.click();
  await page.evaluate(() => { delete document.body.dataset.recognition; });
  await page.getByRole('tab', { name: 'Predict' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-recognition', 'aborted');
  await emit('Result after leaving Ask');
  await page.getByRole('tab', { name: /Ask/i }).click();
  await expect(input).toHaveValue('Keep this draft');
  await dictate.click();
  await emit('What is the weather?');
  await expect(input).toHaveValue('What is the weather?');
  expect(sent).toHaveLength(0);
  await input.fill('Who is the top scorer?');
  await page.getByRole('button', { name: 'Ask the match' }).click();
  const answers = page.locator('.answer-bubble > p');
  await expect(answers).toHaveCount(1);
  await input.fill('What is the weather?');
  await page.getByRole('button', { name: 'Ask the match' }).click();
  await expect(answers).toHaveCount(2);
  expect(sent).toEqual(['Who is the top scorer?', 'What is the weather?']);
  await page.getByRole('button', { name: 'Read answer aloud' }).first().click();
  await expect(page.locator('body')).toHaveAttribute('data-spoken', await answers.first().innerText());
  await expect(page.getByRole('button', { name: 'Stop reading' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Read answer aloud' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-spoken', await answers.last().innerText());
  await page.getByRole('button', { name: 'Stop reading' }).click();
  await expect(page.locator('body')).not.toHaveAttribute('data-spoken');
});

test('BONUS-3 denied microphone permission preserves typed input and manual submission', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechRecognition', { value: class {
      onerror?: () => void;
      start() { this.onerror?.(); }
      abort() {}
    } });
  });
  await openDemo(page);
  const input = page.getByLabel('Your question');
  await input.fill('What is the weather?');
  await page.getByRole('button', { name: 'Dictate question' }).click();
  await expect(page.getByRole('alert')).toContainText('You can still type');
  await expect(input).toHaveValue('What is the weather?');
  await page.getByRole('button', { name: 'Ask the match' }).click();
  await expect(page.locator('.qa-pair')).toHaveCount(1);
});

test('BONUS-2 BONUS-3 unsupported capabilities leave public text questions available', async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition', 'PushManager', 'speechSynthesis']) {
      Object.defineProperty(window, name, { value: undefined });
    }
  });
  await openDemo(page);
  await expect(page.getByRole('button', { name: 'Wicket alerts' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Dictate question' })).toHaveCount(0);
  await page.getByLabel('Your question').fill('What is the score?');
  await page.getByRole('button', { name: 'Ask the match' }).click();
  await expect(page.locator('.qa-pair')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Read answer aloud' })).toHaveCount(0);
});

test('BONUS-2 handles denial, rolls back a failed subscription and disables a registered endpoint', async ({ page }) => {
  await page.addInitScript(() => {
    let active = false;
    const subscription = {
      endpoint: 'https://push.example.invalid/local/' + crypto.randomUUID(),
      toJSON: () => ({ keys: { auth: 'synthetic-auth', p256dh: 'synthetic-key' } }),
      unsubscribe: async () => { active = false; return true; },
    };
    Object.defineProperty(Notification, 'requestPermission', { value: async () => document.body.dataset.consent ?? 'denied' });
    Object.defineProperty(PushManager.prototype, 'getSubscription', { value: async () => active ? subscription : null });
    Object.defineProperty(PushManager.prototype, 'subscribe', { value: async () => { active = true; return subscription; } });
  });
  await openDemo(page);
  await signUp(page);
  const enable = page.getByRole('button', { name: 'Wicket alerts' });
  const subscribed = () => page.evaluate(async () => !!(await (await navigator.serviceWorker.ready).pushManager.getSubscription()));
  await enable.click();
  await expect(page.getByText('Notification permission was declined.')).toBeVisible();
  expect(await subscribed()).toBe(false);
  await page.evaluate(() => { document.body.dataset.consent = 'granted'; });
  await page.route('**/api/push/subscribe', route => route.fulfill({ status: 503, json: { error: 'Test outage' } }), { times: 1 });
  await enable.click();
  await expect(page.getByText('Test outage')).toBeVisible();
  expect(await subscribed()).toBe(false);
  await enable.click();
  await expect(page.getByText('Wicket alerts are on.')).toBeVisible();
  expect(await subscribed()).toBe(true);
  await page.getByRole('button', { name: 'Disable alerts' }).click();
  await expect(page.getByText('Wicket alerts disabled.')).toBeVisible();
  expect(await subscribed()).toBe(false);
});

test('BONUS-2 installed service worker groups duplicate wicket pushes by committed delivery', async ({ page, context }) => {
  await context.grantPermissions(['notifications'], { origin: listener.origin });
  const cdp = await context.newCDPSession(page);
  let registrationId = '';
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    const found = registrations.find(row => !row.isDeleted && row.scopeURL === listener.origin + '/');
    if (found) registrationId = found.registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  await openDemo(page);
  await expect.poll(() => registrationId).not.toBe('');
  const push = (seq: number, body: string) => cdp.send('ServiceWorker.deliverPushMessage', {
    origin: listener.origin, registrationId, data: JSON.stringify({ matchId: 'demo', seq, body }),
  });
  const notices = () => page.evaluate(async () => {
    const all = await (await navigator.serviceWorker.ready).getNotifications();
    return all.map(item => ({ tag: item.tag, body: item.body, match: item.data.matchId }))
      .sort((a, b) => a.tag.localeCompare(b.tag));
  });
  try {
    await push(71, 'Test batter out');
    await expect.poll(notices).toEqual([{ tag: 'wicket/demo/71', body: 'Test batter out', match: 'demo' }]);
    await push(71, 'Duplicate must be ignored');
    await push(72, 'Second wicket');
    await expect.poll(notices).toEqual([
      { tag: 'wicket/demo/71', body: 'Test batter out', match: 'demo' },
      { tag: 'wicket/demo/72', body: 'Second wicket', match: 'demo' },
    ]);
  } finally {
    await page.evaluate(async () => {
      for (const item of await (await navigator.serviceWorker.ready).getNotifications()) item.close();
    });
    await cdp.detach();
  }
});
