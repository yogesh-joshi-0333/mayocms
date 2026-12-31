import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { waitForAdmin } from './helpers';

// A new owner with nothing but a browser: setup wizard, sign in, write a post, see it on the site.
// This test starts its own empty site (the shared one is installed by the global setup).

const coreDir = resolve(import.meta.dirname, '..', '..');
const OWNER = { username: 'wizardowner', email: 'wizard-owner@example.com', password: 'Wizard-Pass-123' };

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = createServer();
    srv.once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => ok(port));
    });
  });
}

test('a fresh site: setup wizard, sign in, publish a post, see it on the site', async ({ browser }) => {
  test.setTimeout(180_000);
  const cli = join(coreDir, 'dist', 'server', 'cli.js');
  if (!existsSync(cli)) throw new Error('dist/ is missing: run `npm run build` before `npm run test:e2e`.');
  const siteDir = mkdtempSync(join(tmpdir(), 'mayo-e2e-wizard-'));
  const port = await freePort();
  const baseURL = `http://127.0.0.1:${port}`;
  let stderr = '';
  const server = spawn(process.execPath, [cli, 'start'], {
    cwd: siteDir,
    env: { ...process.env, MAYO_SITE_DIR: siteDir, HOST: '127.0.0.1', PORT: String(port), SITE_URL: baseURL, LOG_LEVEL: 'silent' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  server.stderr.on('data', (chunk) => (stderr += String(chunk)));
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    let healthy = false;
    for (let i = 0; i < 150 && !healthy; i++) {
      healthy = await fetch(`${baseURL}/api/v1/setup/health`).then((r) => r.ok, () => false);
      if (!healthy) await new Promise((r) => setTimeout(r, 200));
    }
    if (!healthy) throw new Error(`Mayo did not start within 30s.\n${stderr}`);
    const setupCode = readFileSync(join(siteDir, 'data', 'setup-token'), 'utf8').trim();

    const page = await context.newPage();
    // The front door of an empty site is the wizard.
    await page.goto('/');
    await expect(page).toHaveURL(/\/setup/);
    await expect(page.getByRole('heading', { name: 'Platform Setup Wizard' })).toBeVisible();

    // 1: readiness checks and the setup code.
    await page.locator('#setupCode').fill(setupCode);
    await page.getByRole('button', { name: 'Continue' }).click();
    // 2: database (SQLite is the default).
    await page.getByRole('button', { name: 'Continue' }).click();
    // 3: the site.
    await page.locator('#siteTitle').fill('Wizard Site');
    await page.locator('#tagline').fill('Made with the setup wizard');
    await page.locator('#timezone').fill('Asia/Kolkata');
    await page.getByRole('button', { name: 'Continue' }).click();
    // 4: the owner.
    await page.locator('#adminUsername').fill(OWNER.username);
    await page.locator('#adminEmail').fill(OWNER.email);
    await page.locator('#adminPassword').fill(OWNER.password);
    await page.locator('#confirmPassword').fill(OWNER.password);
    await page.getByRole('button', { name: 'Continue' }).click();
    // 5: look, then install.
    await page.getByRole('button', { name: 'Complete Installation' }).click();
    await expect(page.getByRole('heading', { name: 'Installation Complete!' })).toBeVisible();

    // Sign in with the form.
    await page.getByRole('link', { name: 'Continue to Login' }).click();
    await page.getByLabel('Email or Username').fill(OWNER.email);
    await page.getByLabel('Password', { exact: true }).fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/?$/);
    await waitForAdmin(page);

    // Write and publish a post.
    await page.goto('/admin/content/post/new');
    await waitForAdmin(page);
    await page.getByLabel('Title', { exact: true }).fill('First post from the wizard');
    await page.getByLabel('URL Slug').fill('first-post-from-the-wizard');
    const editor = page.getByRole('textbox', { name: 'Content editor' });
    await editor.click();
    await page.keyboard.type('Everything here came from the setup wizard.');
    await page.getByLabel('Publication status').selectOption('published');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Published.', { exact: true })).toBeVisible();

    // Visitors see it.
    const visitor = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    const site = await visitor.newPage();
    await site.goto('/post/first-post-from-the-wizard');
    await expect(site.getByText('Everything here came from the setup wizard.')).toBeVisible();
    await visitor.close();
  } finally {
    await context.close();
    server.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
