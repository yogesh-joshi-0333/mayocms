import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('B5: declarative plugin settings pages & failure counter (G14)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(auth && cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b5-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Plugin Settings',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      false
    );
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('saves declarative plugin settings, makes them readable via ctx.options.get, and rejects undeclared/invalid values', async () => {
    const zip = new AdmZip();
    const manifest = {
      slug: 'settings-demo',
      name: 'Settings Demo',
      version: '1.0.0',
      entry: 'index.cjs',
      permissions: ['admin:page', 'options:own', 'rest:register'],
      settings: [
        { key: 'greeting', label: 'Greeting', type: 'text', default: 'Hello' },
        { key: 'maxItems', label: 'Max Items', type: 'number', default: 5 },
        { key: 'enabled', label: 'Enabled', type: 'boolean', default: true },
        { key: 'mode', label: 'Mode', type: 'select', options: ['fast', 'safe'], default: 'safe' },
      ],
    };
    const code = `
      module.exports = {
        register(ctx) {
          const router = ctx.createRouter();
          router.get('/read', async (_req, res) => {
            const greeting = await ctx.options.get('greeting');
            const mode = await ctx.options.get('mode');
            res.json({ greeting, mode });
          });
          ctx.mountApiRouter('/', router);
        }
      };
    `;
    zip.addFile('settings-demo/plugin.json', Buffer.from(JSON.stringify(manifest)));
    zip.addFile('settings-demo/index.cjs', Buffer.from(code));

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'settings-demo.zip');
    const upRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
    expect(upRes.status).toBe(201);

    const toggleRes = await send('POST', '/api/v1/plugins/settings-demo/toggle', {
      grantedPermissions: manifest.permissions,
    });
    expect(toggleRes.status).toBe(200);

    // List plugins includes failureCount & settings
    const listJson = (await (await send('GET', '/api/v1/plugins')).json()) as {
      data: { items: Array<{ slug: string; failureCount: number; settings?: unknown[] }> };
    };
    const item = listJson.data.items.find((p) => p.slug === 'settings-demo');
    expect(item?.failureCount).toBe(0);
    expect(item?.settings?.length).toBe(4);

    // Reject undeclared key
    const undeclared = await send('PUT', '/api/v1/plugins/settings-demo/settings', {
      hackedKey: 'nope',
    });
    expect(undeclared.status).toBe(400);

    // Reject invalid select option & invalid number
    const badSelect = await send('PUT', '/api/v1/plugins/settings-demo/settings', {
      mode: 'turbo',
    });
    expect(badSelect.status).toBe(400);

    const badNumber = await send('PUT', '/api/v1/plugins/settings-demo/settings', {
      maxItems: 'not-a-number',
    });
    expect(badNumber.status).toBe(400);

    // Save valid values
    const saveRes = await send('PUT', '/api/v1/plugins/settings-demo/settings', {
      greeting: 'Welcome aboard',
      maxItems: 12,
      enabled: false,
      mode: 'fast',
    });
    expect(saveRes.status).toBe(200);

    // Plugin reads saved values via ctx.options.get
    const pluginRes = await fetch(`${baseUrl}/api/v1/settings-demo/read`);
    expect(pluginRes.status).toBe(200);
    const pluginJson = (await pluginRes.json()) as { greeting: string; mode: string };
    expect(pluginJson).toEqual({ greeting: 'Welcome aboard', mode: 'fast' });
  });
  it('serves the settings page only once admin:page is approved, not merely declared', async () => {
    const zip = new AdmZip();
    const manifest = {
      slug: 'unapproved-settings',
      name: 'Unapproved Settings',
      version: '1.0.0',
      entry: 'index.cjs',
      permissions: ['admin:page', 'options:own'],
      settings: [{ key: 'greeting', label: 'Greeting', type: 'text', default: 'Hi' }],
    };
    zip.addFile('unapproved-settings/plugin.json', Buffer.from(JSON.stringify(manifest)));
    zip.addFile('unapproved-settings/index.cjs', Buffer.from('module.exports = { register() {} };'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'unapproved-settings.zip');
    const upRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(upRes.status).toBe(201);

    // Uploaded but never activated: nobody has approved its permissions yet.
    expect((await send('GET', '/api/v1/plugins/unapproved-settings/settings')).status).toBe(400);
    expect((await send('PUT', '/api/v1/plugins/unapproved-settings/settings', { greeting: 'x' })).status).toBe(400);

    expect((await send('POST', '/api/v1/plugins/unapproved-settings/toggle', { grantedPermissions: manifest.permissions })).status).toBe(200);
    expect((await send('GET', '/api/v1/plugins/unapproved-settings/settings')).status).toBe(200);
  });
});
