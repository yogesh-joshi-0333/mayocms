import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execAll } from '../../src/server/db/async-adapter.js';
import { passwordResetTokens } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Usernames and emails are one identity regardless of letter case, on every
// database (SQLite compares case-sensitively, MySQL does not by default).
describe('core auth identity case handling', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, cookie = '') =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (email: string, password: string) => {
    const res = await send('POST', '/api/v1/auth/login', { email, password });
    return { status: res.status, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-authid-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    resetLoginRateLimits();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'I', adminUsername: 'Owner', adminEmail: 'Owner@Id.test', adminPassword: 'Password123' });
    adminCookie = (await login('owner', 'Password123')).cookie;
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('signs in by username or email in any letter case', async () => {
    expect(adminCookie).not.toBe('');
    expect((await login('OWNER@ID.TEST', 'Password123')).status).toBe(200);
    const made = await send('POST', '/api/v1/users', { username: 'MixedCase', email: 'Mixed@Id.test', displayName: 'Mixed', password: 'Password123!', roleId: 'author' }, adminCookie);
    expect(made.status).toBe(201);
    expect((await login('mixedcase', 'Password123!')).status).toBe(200);
    expect((await login('MIXED@id.test', 'Password123!')).status).toBe(200);
  });

  it('refuses a second account whose username or email differs only in case', async () => {
    const dupName = await send('POST', '/api/v1/users', { username: 'MIXEDCASE', email: 'other@id.test', displayName: 'Other', password: 'Password123!', roleId: 'author' }, adminCookie);
    expect(dupName.status).toBe(409);
    const dupMail = await send('POST', '/api/v1/users/invite', { email: 'mixed@ID.test', roleId: 'author' }, adminCookie);
    expect(dupMail.status).toBe(409);
  });

  it('shows failed attempts made with the username in login history', async () => {
    expect((await login('MixedCase', 'wrong-password')).status).toBeGreaterThanOrEqual(400);
    const ok = await login('mixedcase', 'Password123!');
    const items = (await (await send('GET', '/api/v1/auth/login-history', undefined, ok.cookie)).json()).data as Array<{ ok: boolean }>;
    expect(items.some((i) => !i.ok)).toBe(true);
  });

  it('issues a password reset token when the username case differs', async () => {
    const before = (await execAll(getDatabase(process.env.DATABASE_PATH).db.select().from(passwordResetTokens))).length;
    const res = await send('POST', '/api/v1/auth/password-reset/request', { identifier: 'MIXEDCASE' });
    expect(res.status).toBe(200);
    // The mail send runs after the answer; give it a moment to store the token.
    await new Promise((r) => setTimeout(r, 300));
    const after = (await execAll(getDatabase(process.env.DATABASE_PATH).db.select().from(passwordResetTokens))).length;
    expect(after).toBeGreaterThan(before);
  });
});
