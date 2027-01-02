import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { getSharedState } from '../../src/server/services/shared/shared-state.js';

// Security follow-up F4: a session alone must not be enough to add a lasting way to sign in.
describe('adding a way to sign in needs the current password', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify(body) });
  const code = async (res: Response) => ((await res.json()) as { error?: { code: string } }).error?.code;

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-reauth-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'R', adminUsername: 'owner', adminEmail: 'owner@r.test', adminPassword: 'Password123' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'owner', password: 'Password123' }) });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const endpoints: Array<[string, Record<string, unknown>]> = [
    ['/api/v1/auth/totp/setup', {}],
    ['/api/v1/auth/app-passwords', { name: 'cli' }],
    ['/api/v1/auth/passkeys/register/options', {}],
  ];

  it('refuses without a password, and with a wrong one (403, never 401, so the session stays)', async () => {
    for (const [path, body] of endpoints) {
      const none = await post(path, body);
      expect(none.status, `${path} without a password`).toBe(403);
      expect(await code(none)).toBe('PASSWORD_REQUIRED');
      const wrong = await post(path, { ...body, password: 'not-my-password' });
      expect(wrong.status, `${path} with a wrong password`).toBe(403);
      expect(await code(wrong)).toBe('PASSWORD_INCORRECT');
    }
    // Nothing was created, and the session still works.
    const list = (await (await fetch(`${baseUrl}/api/v1/auth/app-passwords`, { headers: { Cookie: cookie } })).json()) as { data: { items?: unknown[] } | unknown[] };
    const items = Array.isArray(list.data) ? list.data : (list.data.items ?? []);
    expect(items).toHaveLength(0);
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } })).status).toBe(200);
  });

  it('works with the current password', async () => {
    for (const [path, body] of endpoints) {
      const res = await post(path, { ...body, password: 'Password123' });
      expect([200, 201], `${path} with the right password`).toContain(res.status);
    }
  });

  it('reports a server fault while checking the current password as a server error, not a wrong password', async () => {
    const spy = vi.spyOn(getSharedState(), 'counts').mockRejectedValueOnce(new Error('database unavailable'));
    try {
      const res = await fetch(`${baseUrl}/api/v1/auth/profile`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify({ currentPassword: 'Password123', newPassword: 'AnotherPass456!' }) });
      expect(spy).toHaveBeenCalled();
      expect(res.status).toBe(500);
      expect(await code(res)).not.toBe('INVALID_PASSWORD');
    } finally {
      spy.mockRestore();
    }
    // The password did not change.
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'owner', password: 'Password123' }) });
    expect(login.status).toBe(200);
  });

  it('changes the password only from a signed-in browser, and limits wrong guesses of the current one', async () => {
    const made = await post('/api/v1/auth/app-passwords', { name: 'script', password: 'Password123' });
    const token = ((await made.json()) as { data: { token: string } }).data.token;
    const basic = `Basic ${Buffer.from(`owner:${token}`).toString('base64')}`;
    const viaApp = await fetch(`${baseUrl}/api/v1/auth/profile`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: basic }, body: JSON.stringify({ currentPassword: 'Password123', newPassword: 'AnotherPass456!' }) });
    expect(viaApp.status).toBe(403);
    expect(await code(viaApp)).toBe('SIGN_IN_REQUIRED');
    // A name change still works with the application password.
    const name = await fetch(`${baseUrl}/api/v1/auth/profile`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: basic }, body: JSON.stringify({ displayName: 'Owner' }) });
    expect(name.status).toBe(200);
    const patch = (currentPassword: string) =>
      fetch(`${baseUrl}/api/v1/auth/profile`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify({ currentPassword, newPassword: 'AnotherPass456!' }) });
    const statuses: number[] = [];
    for (let i = 0; i < 14; i++) statuses.push((await patch(`wrong-${i}`)).status);
    expect(statuses[0]).toBe(403);
    expect(statuses).toContain(429);
  });
});
