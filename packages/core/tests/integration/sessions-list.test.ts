import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { rawQuery } from '../helpers/dialect.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getDatabase } from '../../src/server/db/client.js';
import { MAX_SESSIONS_PER_USER } from '../../src/server/services/auth/auth-service.js';

describe('active sessions list and revoke', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-sess-list-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'SessList',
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

  const login = async () => (((await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '');
  const as = (c: string, method: string, path: string) =>
    fetch(`${baseUrl}${path}`, { method, headers: { Origin: baseUrl, Cookie: c } });

  it('lists sessions, marks current, and truncates IP', async () => {
    const other = await login();
    const res = await as(cookie, 'GET', '/api/v1/auth/sessions');
    const list = (await res.json()).data as Array<{ id: string; current: boolean; ip: string | null }>;
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    for (const s of list) if (s.ip) expect(s.ip).toMatch(/\.x$|…$/);
    expect(other).toBeTruthy();
  });

  it('revokes one other session; cannot revoke current', async () => {
    const other = await login();
    const list = (await (await as(cookie, 'GET', '/api/v1/auth/sessions')).json()).data as Array<{ id: string; current: boolean }>;
    const cur = list.find((s) => s.current)!;
    expect((await as(cookie, 'DELETE', `/api/v1/auth/sessions/${cur.id}`)).status).toBe(404);
    expect((await as(other, 'GET', '/api/v1/auth/me')).status).toBe(200);
    const otherView = (await (await as(other, 'GET', '/api/v1/auth/sessions')).json()).data as Array<{ id: string; current: boolean }>;
    const target = otherView.find((s) => s.current)!;
    expect((await as(cookie, 'DELETE', `/api/v1/auth/sessions/${target.id}`)).status).toBe(200);
    expect((await as(other, 'GET', '/api/v1/auth/me')).status).toBe(401);
  });

  it('sign out others keeps current; cap holds at max', async () => {
    const other = await login();
    expect((await as(cookie, 'DELETE', '/api/v1/auth/sessions')).status).toBe(200);
    expect((await as(other, 'GET', '/api/v1/auth/me')).status).toBe(401);
    expect((await as(cookie, 'GET', '/api/v1/auth/me')).status).toBe(200);
    for (let i = 0; i < MAX_SESSIONS_PER_USER + 2; i++) await login();
    const n = Number((await rawQuery('SELECT COUNT(*) AS n FROM sessions'))[0]!.n);
    expect(n).toBeLessThanOrEqual(MAX_SESSIONS_PER_USER);
  });
});
