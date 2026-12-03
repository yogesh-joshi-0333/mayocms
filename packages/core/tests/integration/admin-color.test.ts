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

describe('admin colour is separate from the site colour', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-admincolor-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Colours',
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

  it('stores an admin colour (single or two-colour mix) without touching the site colour', async () => {
    const get = async () =>
      ((await (await fetch(`${baseUrl}/api/v1/settings`, { headers: { Cookie: cookie } })).json()) as { data: Record<string, unknown> }).data;
    const before = await get();
    expect(before.adminColor).toBe('#111113');

    const base = { siteTitle: 'Colours', brandName: 'Mayo', primaryColor: '#2563eb' };
    expect((await send('PUT', '/api/v1/settings', { ...base, adminColor: 'purple' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/settings', { ...base, adminColor: '#6d28d9,#0e7490' })).status).toBe(200);

    const after = await get();
    expect(after).toMatchObject({ adminColor: '#6d28d9,#0e7490', primaryColor: '#2563eb' });
    // The sign-in page reads settings anonymously, so the admin colour is public.
    const anon = ((await (await fetch(`${baseUrl}/api/v1/settings`)).json()) as { data: Record<string, unknown> }).data;
    expect(anon.adminColor).toBe('#6d28d9,#0e7490');
  });
});
