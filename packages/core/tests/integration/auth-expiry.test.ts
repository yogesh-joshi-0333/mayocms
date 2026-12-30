import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { rawQuery } from '../helpers/dialect.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resolveSession } from '../../src/server/services/auth/auth-service.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

const cookieOf = (h: string | null) => (h ?? '').split(';')[0] ?? '';
const basic = (token: string) => `Basic ${Buffer.from(`admin:${token}`).toString('base64')}`;

describe('application password expiry and session idle timeout (SEC-006/SEC-015)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = {
    site: process.env.MAYO_SITE_DIR,
    db: process.env.DATABASE_PATH,
    idle: process.env.SESSION_IDLE_TIMEOUT_HOURS,
  };

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...headers },
      body: JSON.stringify(body),
    });
  const me = (headers: Record<string, string>) => fetch(`${baseUrl}/api/v1/auth/me`, { headers });
  const login = async () => {
    const res = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    expect(res.status).toBe(200);
    cookie = cookieOf(res.headers.get('set-cookie'));
    return cookie;
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-auth-expiry-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    delete process.env.SESSION_IDLE_TIMEOUT_HOURS;
    loadEnvConfig(true);
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post('/api/v1/setup/install', {
      siteTitle: 'Expiry',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    expect(install.status).toBe(200);
    await login();
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    if (prev.idle === undefined) delete process.env.SESSION_IDLE_TIMEOUT_HOURS;
    else process.env.SESSION_IDLE_TIMEOUT_HOURS = prev.idle;
    loadEnvConfig(true);
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('creates an application password with an expiry, lists it, and refuses it once expired', async () => {
    const before = Date.now();
    const res = await post(
      '/api/v1/auth/app-passwords',
      { name: 'phone', password: 'SuperSecret123!', expiresInDays: 30 },
      { Cookie: cookie }
    );
    expect(res.status).toBe(201);
    const created = (await res.json()).data as { id: string; token: string; expiresAt: string | null };
    expect(created.expiresAt).toBeTruthy();
    const expiresMs = Date.parse(created.expiresAt!);
    expect(expiresMs).toBeGreaterThan(before + 29 * 24 * 3600_000);
    expect(expiresMs).toBeLessThan(before + 31 * 24 * 3600_000);

    const list = (await (await fetch(`${baseUrl}/api/v1/auth/app-passwords`, { headers: { Cookie: cookie } })).json())
      .data as Array<{ id: string; expiresAt: string | null }>;
    expect(list.find((i) => i.id === created.id)?.expiresAt).toBe(created.expiresAt);

    expect((await me({ Authorization: basic(created.token) })).status).toBe(200);

    await rawQuery('UPDATE application_passwords SET expires_at = ? WHERE id = ?', [
      '2000-01-01T00:00:00.000Z',
      created.id,
    ]);
    const lastUsed = (await rawQuery('SELECT last_used_at AS v FROM application_passwords WHERE id = ?', [created.id]))[0]!.v;
    expect((await me({ Authorization: basic(created.token) })).status).toBe(401);
    const after = (await rawQuery('SELECT last_used_at AS v FROM application_passwords WHERE id = ?', [created.id]))[0]!.v;
    expect(after).toBe(lastUsed);
  });

  it('keeps application passwords without an expiry working (existing behaviour)', async () => {
    const res = await post(
      '/api/v1/auth/app-passwords',
      { name: 'forever', password: 'SuperSecret123!' },
      { Cookie: cookie }
    );
    expect(res.status).toBe(201);
    const created = (await res.json()).data as { token: string; expiresAt: string | null };
    expect(created.expiresAt).toBeNull();
    expect((await me({ Authorization: basic(created.token) })).status).toBe(200);
  });

  it('refuses an out-of-range expiry', async () => {
    for (const expiresInDays of [0, -1, 3651, 1.5]) {
      const res = await post(
        '/api/v1/auth/app-passwords',
        { name: 'bad', password: 'SuperSecret123!', expiresInDays },
        { Cookie: cookie }
      );
      expect(res.status).toBe(400);
    }
  });

  it('signs out a session idle longer than SESSION_IDLE_TIMEOUT_HOURS and deletes its row', async () => {
    process.env.SESSION_IDLE_TIMEOUT_HOURS = '1';
    loadEnvConfig(true);
    try {
      await rawQuery('DELETE FROM sessions');
      const fresh = await login();
      expect((await me({ Cookie: fresh })).status).toBe(200);

      const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
      await rawQuery('UPDATE sessions SET last_seen_at = ?', [twoHoursAgo]);
      expect((await me({ Cookie: fresh })).status).toBe(401);
      const rows = await rawQuery('SELECT COUNT(*) AS n FROM sessions');
      expect(Number(rows[0]!.n)).toBe(0);
    } finally {
      delete process.env.SESSION_IDLE_TIMEOUT_HOURS;
      loadEnvConfig(true);
    }
  });

  it('refreshes last_seen_at on use, throttled, and never idles out when the setting is off', async () => {
    await rawQuery('DELETE FROM sessions');
    const fresh = await login();
    const token = decodeURIComponent(fresh.split('=')[1] ?? '');
    const halfHourAgo = new Date(Date.now() - 30 * 60_000).toISOString();
    await rawQuery('UPDATE sessions SET last_seen_at = ?', [halfHourAgo]);

    process.env.SESSION_IDLE_TIMEOUT_HOURS = '1';
    loadEnvConfig(true);
    try {
      const { db } = getDatabase(process.env.DATABASE_PATH!);
      expect(await resolveSession(db, token)).not.toBeNull();
      const seen = String((await rawQuery('SELECT last_seen_at AS v FROM sessions'))[0]!.v);
      expect(Date.parse(seen)).toBeGreaterThan(Date.parse(halfHourAgo));
    } finally {
      delete process.env.SESSION_IDLE_TIMEOUT_HOURS;
      loadEnvConfig(true);
    }

    // Setting off (the default): an old last_seen_at alone never ends a session.
    await rawQuery('UPDATE sessions SET last_seen_at = ?', ['2000-01-01T00:00:00.000Z']);
    expect((await me({ Cookie: fresh })).status).toBe(200);
  });

  it('fails closed on a malformed expiry or last-seen time (never treats it as never-expires/fresh)', async () => {
    const res = await post(
      '/api/v1/auth/app-passwords',
      { name: 'corrupt', password: 'SuperSecret123!', expiresInDays: 30 },
      { Cookie: cookie }
    );
    expect(res.status).toBe(201);
    const created = (await res.json()).data as { id: string; token: string };
    await rawQuery('UPDATE application_passwords SET expires_at = ? WHERE id = ?', ['not-a-date', created.id]);
    expect((await me({ Authorization: basic(created.token) })).status).toBe(401);

    await rawQuery('DELETE FROM sessions');
    const fresh = await login();
    await rawQuery("UPDATE sessions SET last_seen_at = 'not-a-date', created_at = 'also-not-a-date'");
    process.env.SESSION_IDLE_TIMEOUT_HOURS = '1';
    loadEnvConfig(true);
    try {
      expect((await me({ Cookie: fresh })).status).toBe(401);
      const rows = await rawQuery('SELECT COUNT(*) AS n FROM sessions');
      expect(Number(rows[0]!.n)).toBe(0);
    } finally {
      delete process.env.SESSION_IDLE_TIMEOUT_HOURS;
      loadEnvConfig(true);
    }
  });
});
