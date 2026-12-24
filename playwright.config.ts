import {defineConfig,devices} from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  reporter: [['list'],['html',{open:'never',outputFolder:'playwright-report'}]],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    channel: process.env.BROWSER_CHANNEL ?? 'chrome',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [{name:'chromium',use:{...devices['Desktop Chrome']}}],
});
