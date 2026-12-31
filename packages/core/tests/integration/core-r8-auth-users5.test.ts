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
import { base32Decode, currentStep, hotp } from '../../src/server/services/auth/totp-service.js';
import { rawQuery } from '../helpers/dialect.js';

type Row = { email: string; status: string; code?: string; username?: string; inviteLink?: string };
type ImportData = { dryRun: boolean; created: number; skipped: number; errors: number; rows: Row[] };

describe('core round 8 auth/users 5', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };
  const post = (path: string, body: unknown, c = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(c ? { Cookie: c } : {}) },
      body: JSON.stringify(body),
    });
  const json = async (r: Response) => (await r.json()) as { success: boolean; data?: Record<string, unknown>; error?: { code: string } };
  const importUsers = async (body: unknown, c = cookie) => {
    const res = await post('/api/v1/users/import', body, c);
    return { res, body: (await res.json()) as { data?: ImportData; error?: { code: string } } };
  };
  const totalUsers = async () =>
    ((await (await fetch(`${baseUrl}/api/v1/users?perPage=1`, { headers: { Cookie: cookie } })).json()) as { data: { total: number } }).data.total;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r8-auth-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    delete process.env.MAYO_SECRET_KEY;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post(
      '/api/v1/setup/install',
      { siteTitle: 'R8', adminUsername: 'admin', adminEmail: 'a@r8.test', adminPassword: 'Password123' },
      ''
    );
    expect(install.status).toBe(200);
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'Password123' }, '');
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie).toContain('mayo_session=');
    expect((await post('/api/v1/users', { username: 'ann', email: 'ann@r8.test', displayName: 'Ann', password: 'Password123', roleId: 'author' })).status).toBe(201);
    expect((await post('/api/v1/users', { username: 'sub', email: 'sub@r8.test', displayName: 'Sub', password: 'Password123', roleId: 'subscriber' })).status).toBe(201);
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    if (prev.secret === undefined) delete process.env.MAYO_SECRET_KEY;
    else process.env.MAYO_SECRET_KEY = prev.secret;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('bulk import dry-run reports every row and creates nobody', async () => {
    const before = await totalUsers();
    const { res, body } = await importUsers({
      dryRun: true,
      users: [
        { email: 'New1@R8.test', displayName: 'New One', roleId: 'author' },
        { email: 'ANN@r8.test', roleId: 'author' },
        { email: 'new1@r8.test', roleId: 'editor' },
        { email: 'bad-role@r8.test', roleId: 'no-such-role' },
        { email: 'support@r8.test', roleId: 'subscriber' },
        { email: 'named@r8.test', username: 'support', roleId: 'subscriber' },
        { email: 'creds@r8.test', roleId: 'author', password: 'Password123' },
        { email: 'not-an-email', roleId: 'author' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(body.data).toMatchObject({ dryRun: true, created: 2, skipped: 2, errors: 4 });
    expect(body.data!.rows.map((r) => r.code ?? r.status)).toEqual([
      'would-create',
      'USER_ALREADY_EXISTS',
      'DUPLICATE_IN_IMPORT',
      'ROLE_NOT_FOUND',
      'would-create',
      'RESERVED_USERNAME',
      'UNSUPPORTED_FIELD',
      'VALIDATION_ERROR',
    ]);
    expect(body.data!.rows[4]!.username).toBe('support-user');
    expect(body.data!.rows.every((r) => r.inviteLink === undefined)).toBe(true);
    expect(await totalUsers()).toBe(before);
  });

  it('bulk import creates pending invite-only accounts, then skips them as duplicates', async () => {
    const rows = [
      { email: 'imported1@r8.test', displayName: 'Imported One', roleId: 'author' },
      { email: 'imported2@r8.test', username: 'imported_two', roleId: 'subscriber' },
    ];
    const first = await importUsers({ users: rows });
    expect(first.res.status).toBe(201);
    expect(first.body.data).toMatchObject({ dryRun: false, created: 2, skipped: 0, errors: 0 });
    // Email is not configured in the test site, so the invite links come back once, no-store.
    expect(first.body.data!.rows.every((r) => r.inviteLink?.includes('/admin/reset-password?token='))).toBe(true);
    const list = (await (await fetch(`${baseUrl}/api/v1/users?search=imported`, { headers: { Cookie: cookie } })).json()) as {
      data: { items: { username: string; status: string; roleId: string }[] };
    };
    expect(list.data.items.map((u) => [u.username, u.status, u.roleId])).toEqual([
      ['imported1', 'pending', 'author'],
      ['imported_two', 'pending', 'subscriber'],
    ]);
    const again = await importUsers({ users: rows });
    expect(again.body.data).toMatchObject({ created: 0, skipped: 2, errors: 0 });
    expect((await importUsers({ users: [] })).res.status).toBe(400);
    const tooMany = Array.from({ length: 101 }, (_, i) => ({ email: `bulk${i}@r8.test`, roleId: 'subscriber' }));
    expect((await importUsers({ users: tooMany })).res.status).toBe(400);
    expect((await importUsers({ users: rows }, '')).res.status).toBe(401);
    const subLogin = await post('/api/v1/auth/login', { email: 'sub', password: 'Password123' }, '');
    const subCookie = (subLogin.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect((await importUsers({ users: rows }, subCookie)).res.status).toBe(403);
  });

  it('pending two-factor setup expires and must be restarted', async () => {
    const setup = await json(await post('/api/v1/auth/totp/setup', { password: 'Password123' }));
    const secret = String(setup.data?.secret);
    const expiresAt = Date.parse(String(setup.data?.expiresAt));
    expect(expiresAt).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect(expiresAt).toBeLessThan(Date.now() + 35 * 60_000);
    const status = await json(await fetch(`${baseUrl}/api/v1/auth/totp`, { headers: { Cookie: cookie } }));
    expect(status.data).toMatchObject({ enabled: false, setupPending: true });
    expect(Date.parse(String(status.data?.setupExpiresAt))).toBe(expiresAt);

    await rawQuery('UPDATE user_totp SET created_at = ?', [new Date(Date.now() - 31 * 60_000).toISOString()]);
    const expired = await post('/api/v1/auth/totp/enable', { code: hotp(base32Decode(secret), currentStep()) });
    expect(expired.status).toBe(400);
    expect((await json(expired)).error?.code).toBe('TOTP_SETUP_EXPIRED');
    const after = await json(await fetch(`${baseUrl}/api/v1/auth/totp`, { headers: { Cookie: cookie } }));
    expect(after.data).toMatchObject({ enabled: false, setupPending: false });

    // A fresh setup still enables normally.
    const fresh = await json(await post('/api/v1/auth/totp/setup', { password: 'Password123' }));
    const freshSecret = String(fresh.data?.secret);
    expect((await post('/api/v1/auth/totp/enable', { code: hotp(base32Decode(freshSecret), currentStep()) })).status).toBe(200);
    expect((await post('/api/v1/auth/totp/disable', { password: 'Password123' })).status).toBe(200);
  });

  it('creating an application password warns when the name is already in use', async () => {
    const first = await json(await post('/api/v1/auth/app-passwords', { name: 'Phone sync', password: 'Password123' }));
    expect(first.data?.duplicateName).toBe(false);
    const second = await json(await post('/api/v1/auth/app-passwords', { name: ' phone SYNC ', password: 'Password123' }));
    expect(second.data?.duplicateName).toBe(true);
    expect(String(second.data?.warning)).toContain('already');
    expect(second.data?.token).toBeTruthy();
  });
});
