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


describe('changing the password on /account signs out other sessions', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-pwchange-'));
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

  it('keeps the current session and app passwords, drops every other session', async () => {
    const other = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    const otherCookie = (other.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(otherCookie).not.toBe(cookie);
    const ap = (await (await send('POST', '/api/v1/auth/app-passwords', { name: 'cli' })).json()) as { data: { token: string } };
    const basic = `Basic ${Buffer.from(`admin:${ap.data.token}`).toString('base64')}`;

    const changed = await send('PATCH', '/api/v1/auth/profile', {
      currentPassword: 'SuperSecret123!',
      newPassword: 'EvenMoreSecret456!',
    });
    expect(changed.status).toBe(200);

    expect((await send('GET', '/api/v1/auth/me')).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: otherCookie } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Authorization: basic } })).status).toBe(200);
  });
});
