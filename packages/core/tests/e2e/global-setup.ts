import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request } from '@playwright/test';
import { ADMIN } from './helpers';

const coreDir = resolve(import.meta.dirname, '..', '..');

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

export default async function globalSetup() {
  const cli = join(coreDir, 'dist', 'server', 'cli.js');
  if (!existsSync(cli)) throw new Error('dist/ is missing: run `npm run build` before `npm run test:e2e`.');

  const siteDir = mkdtempSync(join(tmpdir(), 'mayo-e2e-'));
  const port = await freePort();
  const baseURL = `http://127.0.0.1:${port}`;
  let stderr = '';
  const server = spawn(process.execPath, [cli, 'start'], {
    cwd: siteDir,
    env: { ...process.env, MAYO_SITE_DIR: siteDir, HOST: '127.0.0.1', PORT: String(port), SITE_URL: baseURL, LOG_LEVEL: 'silent' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  server.stderr.on('data', (chunk) => (stderr += String(chunk)));

  const teardown = async () => {
    server.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    let healthy = false;
    for (let i = 0; i < 150 && !healthy; i++) {
      healthy = await fetch(`${baseURL}/api/v1/setup/health`).then((r) => r.ok, () => false);
      if (!healthy) await new Promise((r) => setTimeout(r, 200));
    }
    if (!healthy) throw new Error(`Mayo did not start within 30s.\n${stderr}`);

    const api = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL } });
    const install = await api.post('/api/v1/setup/install', {
      headers: { 'X-Mayo-Setup-Token': readFileSync(join(siteDir, 'data', 'setup-token'), 'utf8').trim() },
      data: {
        siteTitle: 'Mayo E2E',
        tagline: 'Browser tests',
        adminUsername: ADMIN.username,
        adminEmail: ADMIN.email,
        adminPassword: ADMIN.password,
        databaseType: 'sqlite',
      },
    });
    if (!install.ok()) throw new Error(`Install failed: ${install.status()} ${await install.text()}`);
    const login = await api.post('/api/v1/auth/login', { data: { email: ADMIN.email, password: ADMIN.password } });
    if (!login.ok()) throw new Error(`Login failed: ${login.status()} ${await login.text()}`);

    // Fixture content for the public pages the accessibility suite visits.
    const tableCell = (type: string, text: string) => ({
      type,
      attrs: { colspan: 1, rowspan: 1, colwidth: null },
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    const fixtures = [
      {
        type: 'post',
        title: 'Hello accessible world',
        slug: 'hello-accessible-world',
        contentBlocks: [
          { type: 'paragraph', content: [{ type: 'text', text: 'A searchable post body about lighthouses.' }] },
          {
            type: 'table',
            content: [
              { type: 'tableRow', content: [tableCell('tableHeader', 'Plan'), tableCell('tableHeader', 'Price')] },
              { type: 'tableRow', content: [tableCell('tableCell', 'Starter'), tableCell('tableCell', 'Free')] },
            ],
          },
        ],
      },
      { type: 'page', title: 'About us', slug: 'about-us', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'About this site.' }] }] },
    ];
    for (const { type, ...body } of fixtures) {
      const res = await api.post(`/api/v1/content/${type}`, { data: { ...body, status: 'published' } });
      if (!res.ok()) throw new Error(`Creating ${type} failed: ${res.status()} ${await res.text()}`);
    }
    const current = (await (await api.get('/api/v1/settings')).json()) as { data: Record<string, unknown> };
    const settings = await api.put('/api/v1/settings', {
      data: { siteTitle: current.data.siteTitle, brandName: current.data.brandName, primaryColor: current.data.primaryColor, registrationOpen: true },
    });
    if (!settings.ok()) throw new Error(`Settings failed: ${settings.status()} ${await settings.text()}`);

    const statePath = join(siteDir, 'admin-state.json');
    await api.storageState({ path: statePath });
    await api.dispose();

    process.env.MAYO_E2E_URL = baseURL;
    process.env.MAYO_E2E_STATE = statePath;
  } catch (err) {
    await teardown();
    throw err;
  }
  return teardown;
}
