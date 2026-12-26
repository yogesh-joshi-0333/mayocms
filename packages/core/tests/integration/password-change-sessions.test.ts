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

  it('an admin setting a user\'s password signs that user out everywhere (e.g. a stolen cookie)', async () => {
    await send('POST', '/api/v1/users', { username: 'victim', email: 'victim@example.com', displayName: 'Victim', password: 'VictimPass123!', roleId: 'editor' });
    const victimLogin = await send('POST', '/api/v1/auth/login', { email: 'victim', password: 'VictimPass123!' }, false);
    const stolen = (victimLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: stolen } })).status).toBe(200);
    const users = (await (await send('GET', '/api/v1/users?search=victim')).json()) as { data: { items: Array<{ id: string; username: string }> } };
    const victimId = users.data.items.find((u) => u.username === 'victim')!.id;

    expect((await send('PATCH', `/api/v1/users/${victimId}`, { password: 'FreshPass456!' })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: stolen } })).status).toBe(401);
    expect((await send('GET', '/api/v1/auth/me')).status).toBe(200); // the admin stays signed in
  });

  it('a weak new password from Users says what is wrong (not a generic payload error)', async () => {
    const res = await send('PATCH', `/api/v1/users/any-id`, { password: 'short' });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { message: string } };
    expect(json.error.message).toMatch(/at least 8 characters/i);
  });

  it('keeps the current session and app passwords, drops every other session', async () => {
    const other = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    const otherCookie = (other.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(otherCookie).not.toBe(cookie);
    const ap = (await (await send('POST', '/api/v1/auth/app-passwords', { name: 'cli', password: 'SuperSecret123!' })).json()) as { data: { token: string } };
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

  it('an app password cannot manage credentials (so revoking a leaked one ends its access)', async () => {
    const ap = (await (await send('POST', '/api/v1/auth/app-passwords', { name: 'leaked', password: 'EvenMoreSecret456!' })).json()) as { data: { id: string; token: string } };
    const basic = `Basic ${Buffer.from(`admin:${ap.data.token}`).toString('base64')}`;
    const viaApp = (method: string, path: string, body: unknown = {}) =>
      fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: basic }, body: JSON.stringify(body) });

    for (const [method, path] of [
      ['POST', '/api/v1/auth/app-passwords'],
      ['DELETE', `/api/v1/auth/app-passwords/${ap.data.id}`],
      ['POST', '/api/v1/auth/passkeys/register/options'],
      ['POST', '/api/v1/auth/passkeys/register/verify'],
      ['DELETE', '/api/v1/auth/passkeys/some-id'],
      ['POST', '/api/v1/auth/totp/setup'],
      ['POST', '/api/v1/auth/totp/enable'],
      ['POST', '/api/v1/auth/totp/disable'],
    ] as const) {
      const res = await viaApp(method, path, { name: 'backup', code: '123456' });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(((await res.json()) as { error?: { code: string } }).error?.code, `${method} ${path}`).toBe('SIGN_IN_REQUIRED');
    }
    // Ordinary API use is unchanged.
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Authorization: basic } })).status).toBe(200);
  });
});
