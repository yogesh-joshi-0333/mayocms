import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

describe('wave2 security leftovers', () => {
  let dir: string; let server: Server; let baseUrl: string; let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(init.headers ?? {}) } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, { method: 'POST', headers, body: JSON.stringify(body) });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-wave2-security-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    loadEnvConfig(true); resetRateLimiters(); resetLoginRateLimits();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post('/api/v1/setup/install', {
      siteTitle: 'Wave2', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    expect(install.status).toBe(200);
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    expect(login.status).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toBeTruthy();
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    loadEnvConfig(true);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a scoped token cannot use the owner-only personal routes (bell, sessions, profile)', async () => {
    const created = await post('/api/v1/auth/api-tokens', { name: 'reader', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie });
    expect(created.status).toBe(201);
    const { token } = (await created.json()).data as { token: string };
    const auth = { Authorization: `Bearer ${token}` };

    // Identity check stays: a token may learn whose it is and what scopes it holds.
    expect((await call('/api/v1/auth/me', { headers: auth })).status).toBe(200);

    for (const path of [
      '/api/v1/notifications',
      '/api/v1/notifications/preferences',
      '/api/v1/auth/totp',
      '/api/v1/auth/security-summary',
      '/api/v1/auth/sessions',
      '/api/v1/auth/login-history',
      '/api/v1/auth/security-events',
      '/api/v1/auth/passkeys',
      '/api/v1/auth/email/pending',
    ]) {
      const res = await call(path, { headers: auth });
      expect(res.status, path).toBe(403);
      expect((await res.json()).error.code, path).toBe('TOKEN_SCOPE');
    }

    const prefs = await call('/api/v1/notifications/preferences', {
      method: 'PUT', headers: auth, body: JSON.stringify({ category: 'comments', emailMode: 'off' }),
    });
    expect(prefs.status).toBe(403);

    const profile = await call('/api/v1/auth/profile', {
      method: 'PATCH', headers: auth, body: JSON.stringify({ displayName: 'Renamed By Token' }),
    });
    expect(profile.status).toBe(403);
    const me = await (await call('/api/v1/auth/me', { headers: { Cookie: cookie } })).json();
    expect(me.data.user.displayName).not.toBe('Renamed By Token');

    // The signed-in browser still uses all of them.
    expect((await call('/api/v1/notifications', { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await call('/api/v1/auth/sessions', { headers: { Cookie: cookie } })).status).toBe(200);
  });
  it('alternating username and email does not double the per-account login budget', async () => {
    resetLoginRateLimits();
    const identifiers = ['admin', 'admin@example.com', 'admin', 'admin@example.com', 'admin'];
    for (const email of identifiers) {
      const res = await post('/api/v1/auth/login', { email, password: 'WrongPassword123!' });
      expect(res.status, email).toBe(401);
    }
    const sixth = await post('/api/v1/auth/login', { email: 'admin@example.com', password: 'WrongPassword123!' });
    expect(sixth.status).toBe(429);
    resetLoginRateLimits();
  });

  it('failed application-password / API-token guesses from one address are throttled', async () => {
    resetRateLimiters();
    const created = await post('/api/v1/auth/api-tokens', { name: 'throttle-check', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie });
    expect(created.status).toBe(201);
    const { token } = (await created.json()).data as { token: string };
    for (let i = 0; i < 30; i++) {
      const res = await call('/api/v1/auth/me', { headers: { Authorization: `Bearer mayo_pat_wrong-${i}` } });
      expect(res.status, `guess ${i + 1}`).toBe(401);
    }
    const over = await call('/api/v1/auth/me', { headers: { Authorization: 'Bearer mayo_pat_wrong-31' } });
    expect(over.status).toBe(429);
    // The throttle is per address, like the login budget: even the real token
    // waits out the window from a guessing address, then works again.
    expect((await call('/api/v1/auth/me', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(429);
    resetRateLimiters();
    expect((await call('/api/v1/auth/me', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it('email-verification token guesses are rate limited like password reset', async () => {
    resetRateLimiters();
    for (let i = 0; i < 20; i++) {
      const res = await post('/api/v1/auth/verify-email', { token: `not-a-real-token-${i}` });
      expect(res.status, `guess ${i + 1}`).toBe(400);
    }
    const over = await post('/api/v1/auth/verify-email', { token: 'not-a-real-token-21' });
    expect(over.status).toBe(429);
    resetRateLimiters();
  });

  it('guessing the current password from a signed-in session is throttled per account', async () => {
    resetRateLimiters();
    for (let i = 0; i < 10; i++) {
      const res = await post('/api/v1/auth/app-passwords', { name: `guess-${i}`, password: 'WrongPassword123!' }, { Cookie: cookie });
      expect(res.status, `guess ${i + 1}`).toBe(403);
    }
    const over = await post('/api/v1/auth/app-passwords', { name: 'after-guesses', password: 'SuperSecret123!' }, { Cookie: cookie });
    expect(over.status).toBe(429);
    resetRateLimiters();
    const ok = await post('/api/v1/auth/app-passwords', { name: 'after-reset', password: 'SuperSecret123!' }, { Cookie: cookie });
    expect(ok.status).toBe(201);
  });

});
