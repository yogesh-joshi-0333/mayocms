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
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { getSharedState } from '../../src/server/services/shared/shared-state.js';
import { base32Decode, currentStep, hotp } from '../../src/server/services/auth/totp-service.js';

const codeAt = (secret: string) => hotp(base32Decode(secret), currentStep());

describe('core round 7 auth/users leftovers', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  let editorId = '';
  let subscriberCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };

  const call = (method: string, path: string, body?: unknown, cookie = adminCookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const login = (identifier: string, password: string) =>
    call('POST', '/api/v1/auth/login', { email: identifier, password }, '');
  const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r7-auth-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    delete process.env.MAYO_SECRET_KEY;
    resetRateLimiters();
    resetLoginRateLimits();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await call('POST', '/api/v1/setup/install', {
      siteTitle: 'R7',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
    }, '');
    expect(install.status).toBe(200);
    adminCookie = cookieOf(await login('admin', 'SuperSecret123!'));
    expect(adminCookie).toContain('=');
    const editor = await call('POST', '/api/v1/users', {
      username: 'editor1', email: 'editor@example.com', displayName: '=2+5', password: 'EditorPass123!', roleId: 'editor',
    });
    expect(editor.status).toBe(201);
    editorId = ((await editor.json()) as { data: { user: { id: string } } }).data.user.id;
    const sub = await call('POST', '/api/v1/users', {
      username: 'sub1', email: 'sub@example.com', displayName: 'Sub One', password: 'SubPass123!', roleId: 'subscriber',
    });
    expect(sub.status).toBe(201);
    subscriberCookie = cookieOf(await login('sub1', 'SubPass123!'));
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    if (prev.secret === undefined) delete process.env.MAYO_SECRET_KEY; else process.env.MAYO_SECRET_KEY = prev.secret;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('an administrator can unlock a locked account from the admin API', async () => {
    resetLoginRateLimits();
    for (let i = 0; i < 6; i++) await login('editor1', 'wrong-password');
    expect((await login('editor1', 'EditorPass123!')).status).toBe(429);
    // The people list says who is paused, and only them.
    const paused = async () => ((await (await call('GET', '/api/v1/users')).json()) as { data: { items: { username: string; signInPaused: boolean }[] } }).data.items.filter((u) => u.signInPaused).map((u) => u.username);
    expect(await paused()).toEqual(['editor1']);
    // A spent two-factor ticket budget must be cleared by the same unlock.
    await getSharedState().hit('totp-ticket', `user:${editorId}`, 60_000, Date.now());

    expect((await call('POST', `/api/v1/users/${editorId}/unlock`, {}, subscriberCookie)).status).toBe(403);
    expect((await call('POST', '/api/v1/users/no-such-id/unlock', {})).status).toBe(404);
    const res = await call('POST', `/api/v1/users/${editorId}/unlock`, {});
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const json = (await res.json()) as { data: { unlocked: boolean; username: string } };
    expect(json.data).toMatchObject({ unlocked: true, username: 'editor1' });
    expect(await paused()).toEqual([]);
    expect(await getSharedState().peek('totp-ticket', `user:${editorId}`)).toBeNull();
    expect((await login('editor1', 'EditorPass123!')).status).toBe(200);
  });

  it('a successful sign-in clears failures counted under both username and email', async () => {
    resetLoginRateLimits();
    for (let i = 0; i < 4; i++) expect((await login('editor1', 'wrong-password')).status).toBe(401);
    expect((await login('editor@example.com', 'EditorPass123!')).status).toBe(200);
    // Four more wrong tries stay under the limit only if the first four were forgotten.
    for (let i = 0; i < 4; i++) expect((await login('editor1', 'wrong-password')).status).toBe(401);
    expect((await login('editor1', 'EditorPass123!')).status).toBe(200);
  });

  it('signing out other sessions reports how many were ended', async () => {
    resetLoginRateLimits();
    const other1 = cookieOf(await login('admin', 'SuperSecret123!'));
    const other2 = cookieOf(await login('admin', 'SuperSecret123!'));
    const res = await call('DELETE', '/api/v1/auth/sessions');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { revoked: boolean; revokedCount: number } };
    expect(json.data.revoked).toBe(true);
    expect(json.data.revokedCount).toBeGreaterThanOrEqual(2);
    expect((await call('GET', '/api/v1/auth/me', undefined, other1)).status).toBe(401);
    expect((await call('GET', '/api/v1/auth/me', undefined, other2)).status).toBe(401);
    expect((await call('GET', '/api/v1/auth/me')).status).toBe(200);
    const again = (await (await call('DELETE', '/api/v1/auth/sessions')).json()) as { data: { revokedCount: number } };
    expect(again.data.revokedCount).toBe(0);
  });

  it('exports users as a safe CSV with no credential material', async () => {
    expect((await call('GET', '/api/v1/users/export', undefined, subscriberCookie)).status).toBe(403);
    expect((await call('GET', '/api/v1/users/export', undefined, '')).status).toBe(401);
    const res = await call('GET', '/api/v1/users/export');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('content-disposition')).toContain('users.csv');
    const csv = await res.text();
    expect(csv.split('\n')[0]).toContain('username');
    expect(csv).toContain('editor1');
    expect(csv).toContain('editor@example.com');
    // Spreadsheet formula injection: a display name starting with = is neutralised.
    expect(csv).toContain("'=2+5");
    expect(csv).not.toContain('passwordHash');
    expect(csv).not.toContain('$argon2');
  });

  it('turning on two-factor flags application passwords and can end them by choice', async () => {
    resetLoginRateLimits();
    const created = await call('POST', '/api/v1/auth/app-passwords', { name: 'R7 app', password: 'SuperSecret123!' });
    expect(created.status).toBe(201);
    const token = ((await created.json()) as { data: { token: string } }).data.token;
    const basic = () =>
      fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Basic ${Buffer.from(`admin:${token}`).toString('base64')}` },
      });
    expect((await basic()).status).toBe(200);

    const status = (await (await call('GET', '/api/v1/auth/totp')).json()) as {
      data: { enabled: boolean; applicationPasswords: number };
    };
    expect(status.data.applicationPasswords).toBe(1);

    // Default: flagged, not ended (existing integrations keep working).
    let setup = (await (await call('POST', '/api/v1/auth/totp/setup', { password: 'SuperSecret123!' })).json()) as {
      data: { secret: string };
    };
    const enabled = await call('POST', '/api/v1/auth/totp/enable', { code: codeAt(setup.data.secret) });
    expect(enabled.status).toBe(200);
    const enabledJson = (await enabled.json()) as {
      data: { applicationPasswordsRemaining: number; applicationPasswordWarning: string | null };
    };
    expect(enabledJson.data.applicationPasswordsRemaining).toBe(1);
    expect(enabledJson.data.applicationPasswordWarning).toContain('application password');
    expect((await basic()).status).toBe(200);

    // By choice: ended at enable time, so the old token stops working at once.
    expect((await call('POST', '/api/v1/auth/totp/disable', { password: 'SuperSecret123!' })).status).toBe(200);
    setup = (await (await call('POST', '/api/v1/auth/totp/setup', { password: 'SuperSecret123!' })).json()) as {
      data: { secret: string };
    };
    const enabled2 = await call('POST', '/api/v1/auth/totp/enable', {
      code: codeAt(setup.data.secret),
      endApplicationPasswords: true,
    });
    expect(enabled2.status).toBe(200);
    const json2 = (await enabled2.json()) as {
      data: { applicationPasswordsRemaining: number; applicationPasswordsEnded: number; applicationPasswordWarning: string | null };
    };
    expect(json2.data.applicationPasswordsRemaining).toBe(0);
    expect(json2.data.applicationPasswordsEnded).toBe(1);
    expect(json2.data.applicationPasswordWarning).toBeNull();
    expect((await basic()).status).toBe(401);
  });
});
