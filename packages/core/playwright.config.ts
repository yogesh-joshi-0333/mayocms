import { defineConfig } from '@playwright/test';

// Browser tests against the built site (run `npm run build` first). global-setup.ts starts Mayo
// on a temporary site folder and a free port, installs it and saves an admin session.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.ts',
  globalSetup: './tests/e2e/global-setup.ts',
  // One server and one database for the whole run, so tests run one at a time.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    baseURL: process.env.MAYO_E2E_URL,
    storageState: process.env.MAYO_E2E_STATE,
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
