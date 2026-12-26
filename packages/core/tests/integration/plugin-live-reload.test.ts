import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { startPluginDevWatcher } from '../../src/server/routes/plugins.js';
import { runCli } from '../../src/server/cli.js';

/** Polls until check() is true (file watching is asynchronous). */
async function waitFor(check: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('condition not met in time');
}

describe('item 12: plugin live reload in development', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let stopWatcher = () => {};
  const messages: string[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const post = (path: string, body: unknown = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  const hello = async () => {
    const r = await fetch(`${baseUrl}/api/v1/live-kit/hello`);
    return r.status === 200 ? ((await r.json()) as Record<string, unknown>) : null;
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-live-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await post('/api/v1/setup/install', {
      siteTitle: 'Live',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    await runCli(['scaffold:plugin', 'live-kit'], { baseDir: tempBaseDir, dbPath: process.env.DATABASE_PATH });
    await fetch(`${baseUrl}/api/v1/plugins`, { headers: { Cookie: cookie } }); // discover
    const manifest = JSON.parse(readFileSync(join(tempBaseDir, 'plugins', 'live-kit', 'plugin.json'), 'utf8')) as {
      permissions: string[];
    };
    expect((await post('/api/v1/plugins/live-kit/toggle', { grantedPermissions: manifest.permissions })).status).toBe(200);
    stopWatcher = startPluginDevWatcher({
      info: (m) => messages.push(m),
      warn: (m) => messages.push(m),
      error: (_o, m) => messages.push(m),
    });
  }, 60_000);

  afterAll(() => {
    stopWatcher();
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('restarts the plugin with new code when a file changes', async () => {
    expect(await hello()).toEqual({ plugin: 'live-kit', ok: true });
    const entry = join(tempBaseDir, 'plugins', 'live-kit', 'index.cjs');
    writeFileSync(entry, readFileSync(entry, 'utf8').replace("ok: true", "ok: true, version: 2"));
    await waitFor(async () => (await hello())?.version === 2);
    expect(messages.some((m) => m.includes("'live-kit' reloaded"))).toBe(true);
  }, 30_000);

  it('deactivates (never auto-grants) when plugin.json asks for new permissions', async () => {
    const manifestPath = join(tempBaseDir, 'plugins', 'live-kit', 'plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { permissions: string[] };
    manifest.permissions.push('storage');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    await waitFor(async () => (await hello()) === null);
    // The message follows the switch-off; on a busy computer a moment later.
    await waitFor(async () => messages.some((m) => m.includes('changed its permissions')));
    const list = (await (await fetch(`${baseUrl}/api/v1/plugins`, { headers: { Cookie: cookie } })).json()) as {
      data: { items: Array<{ slug: string; isActive: boolean }> };
    };
    const entry = list.data.items.find((p) => p.slug === 'live-kit');
    expect(entry?.isActive).toBe(false);
  }, 30_000);
});
