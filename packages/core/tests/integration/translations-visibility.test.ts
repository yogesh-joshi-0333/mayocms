import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';


describe('translation siblings are filtered for unprivileged callers', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-translations-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Tr',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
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

  it('anonymous callers see only published public siblings; editors see all', async () => {
    await send('PUT', '/api/v1/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'hi', 'fr'] });
    const make = async (body: Record<string, unknown>) =>
      ((await (await send('POST', '/api/v1/content/post', body)).json()) as { data: { post: { id: string } } }).data.post.id;
    const en = await make({ title: 'Hello', slug: 'tr-hello', status: 'published' });
    const hi = await make({ title: 'Draft Namaste', slug: 'tr-namaste', status: 'draft', locale: 'hi' });
    const fr = await make({ title: 'Members Bonjour', slug: 'tr-bonjour', status: 'published', visibility: 'members', locale: 'fr' });
    for (const target of [hi, fr]) {
      expect((await send('POST', `/api/v1/content/post/${en}/translations/link`, { targetPostId: target })).status).toBe(200);
    }

    const ids = async (auth: boolean) =>
      ((await (await send('GET', `/api/v1/content/post/${en}/translations`, undefined, auth)).json()) as {
        data: { items: Array<{ id: string }> };
      }).data.items.map((i) => i.id).sort();

    expect(await ids(false)).toEqual([en]);
    expect(await ids(true)).toEqual([en, hi, fr].sort());
  });
});
