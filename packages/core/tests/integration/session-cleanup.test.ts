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
import { cleanupExpiredSessions, resolveSession, startSessionCleanup } from '../../src/server/services/auth/auth-service.js';

describe('expired sessions are removed', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-sessions-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Sessions',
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

  const expireAll = () => rawQuery("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'");
  const sessionCount = async () => Number((await rawQuery('SELECT COUNT(*) AS n FROM sessions'))[0]!.n);

  it('deletes an expired session the moment it is used', async () => {
    const token = decodeURIComponent(cookie.split('=')[1] ?? '');
    expect(await sessionCount()).toBeGreaterThan(0);
    await expireAll();
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    expect(await resolveSession(db, token)).toBeNull();
    expect(await sessionCount()).toBe(0);
  });

  it('periodic cleanup removes expired sessions nobody uses again', async () => {
    await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    expect(await sessionCount()).toBe(1);
    await expireAll();
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    await cleanupExpiredSessions(db);
    expect(await sessionCount()).toBe(0);

    // The scheduler runs a first sweep straight away.
    await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    await expireAll();
    const stop = startSessionCleanup(60_000);
    await new Promise((r) => setTimeout(r, 100));
    stop();
    expect(await sessionCount()).toBe(0);
  });

  it('an expired session is refused over HTTP: reads and writes get 401 and the user must log in again (G16)', async () => {
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const me = () => fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } });
    expect((await me()).status).toBe(200);

    await expireAll();
    expect((await me()).status).toBe(401);
    const write = await send('POST', '/api/v1/content/post', { title: 'After expiry', contentBlocks: [] });
    expect(write.status).toBe(401);
    const admin = await fetch(`${baseUrl}/api/v1/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: '{}' });
    expect(admin.status).toBe(401);

    const again = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (again.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect((await me()).status).toBe(200);
  });
});
