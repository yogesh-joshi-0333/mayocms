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
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { truncateIp } from '../../src/server/services/auth/auth-service.js';
import { currentStep, hotp, base32Encode, matchTotp } from '../../src/server/services/auth/totp-service.js';
import {
  cleanupExpiredAuthTokens,
  requestPasswordReset,
  sendEmailVerification,
} from '../../src/server/services/auth/password-reset.js';

describe('core round 6 auth/users leftovers', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const loginCookie = async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r6-auth-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'R6',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    cookie = await loginCookie();
    adminId = (await (await send('GET', '/api/v1/auth/me')).json()).data.user.id;
    await send('PUT', '/api/v1/settings', {
      siteTitle: 'R6',
      siteTagline: 't',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      registrationOpen: true,
    });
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

  it('private answers are no-store; reserved names and self lockout are refused', async () => {
    for (const path of ['/api/v1/auth/me', '/api/v1/auth/sessions', '/api/v1/users', '/api/v1/users/roles']) {
      const res = await send('GET', path);
      expect(res.headers.get('cache-control'), path).toContain('no-store');
    }
    const reserved = await send('POST', '/api/v1/users', {
      username: 'support',
      email: 'support@example.com',
      displayName: 'Support',
      password: 'Password123!',
      roleId: 'author',
    });
    expect(reserved.status).toBe(400);
    expect((await reserved.json()).error.code).toBe('RESERVED_USERNAME');

    // Public sign-up keeps the same silent answer, but creates nothing.
    const anon = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        username: 'official',
        email: 'official@example.com',
        displayName: 'Official',
        password: 'Password123!',
      }),
    });
    expect(anon.status).toBe(201);
    expect(await rawQuery('select id from users where username = ?', ['official'])).toHaveLength(0);

    for (const body of [{ status: 'suspended' }, { roleId: 'editor' }]) {
      const res = await send('PATCH', `/api/v1/users/${adminId}`, body);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('CANNOT_CHANGE_SELF');
    }
    const me = await (await send('GET', '/api/v1/auth/me')).json();
    expect(me.data.user.role).toBe('super-admin');
  });

  it('reset links do not kill verification links; dead tokens are swept', async () => {
    const created = await send('POST', '/api/v1/users', {
      username: 'member1',
      email: 'member1@example.com',
      displayName: 'Member One',
      password: 'Password123!',
      roleId: 'subscriber',
    });
    expect(created.status).toBe(201);
    const member = (await created.json()).data.user;
    const { db } = getDatabase();
    await sendEmailVerification(db, member, { siteUrl: baseUrl, siteName: 'R6' });
    await requestPasswordReset(db, 'member1', { siteUrl: baseUrl, siteName: 'R6' });
    const live = await rawQuery(
      'select purpose from password_reset_tokens where user_id = ? and used_at is null order by purpose',
      [member.id]
    );
    expect(live.map((r) => r.purpose)).toEqual(['email_verification', 'password_reset']);

    await rawQuery(
      "insert into password_reset_tokens (id, user_id, token_hash, purpose, expires_at, used_at) values ('dead1', ?, 'dead-hash-1', 'password_reset', '2020-01-01T00:00:00.000Z', null)",
      [member.id]
    );
    await cleanupExpiredAuthTokens(db);
    expect(await rawQuery("select id from password_reset_tokens where id = 'dead1'")).toHaveLength(0);
    const stillLive = await rawQuery(
      'select purpose from password_reset_tokens where user_id = ? and used_at is null',
      [member.id]
    );
    expect(stillLive).toHaveLength(2);
  });

  it('a suspended account cannot spend a verification link; two-factor off is honest', async () => {
    const created = await send('POST', '/api/v1/users', {
      username: 'pending1',
      email: 'pending1@example.com',
      displayName: 'Pending One',
      password: 'Password123!',
      roleId: 'subscriber',
      status: 'pending',
    });
    const user = (await created.json()).data.user;
    const { link } = await sendEmailVerification(getDatabase().db, user, { siteUrl: baseUrl, siteName: 'R6' });
    const token = new URL(link).searchParams.get('token')!;
    expect((await send('PATCH', `/api/v1/users/${user.id}`, { status: 'suspended' })).status).toBe(200);
    const refused = await fetch(`${baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ token }),
    });
    expect(refused.status).toBe(403);
    expect((await rawQuery('select status from users where id = ?', [user.id]))[0]?.status).toBe('suspended');
    expect((await send('PATCH', `/api/v1/users/${user.id}`, { status: 'pending' })).status).toBe(200);
    const ok = await fetch(`${baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ token }),
    });
    expect(ok.status).toBe(200);
    expect((await rawQuery('select status from users where id = ?', [user.id]))[0]?.status).toBe('active');

    // Turning off two-factor that was never on must not send a false security notice.
    const off = await send('POST', '/api/v1/auth/totp/disable', { password: 'SuperSecret123!' });
    expect(off.status).toBe(409);
    // Codes copied as "123 456" still match.
    const secret = base32Encode(Buffer.alloc(20, 7));
    const code = hotp(Buffer.alloc(20, 7), currentStep());
    expect(matchTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`)).not.toBeNull();
    expect(truncateIp('unknown')).toBeNull();
  });

  it('application passwords accept spaced copies, show expiry, and can all be ended alone', async () => {
    const made = await send('POST', '/api/v1/auth/app-passwords', {
      name: 'R6 phone',
      password: 'SuperSecret123!',
      expiresInDays: 30,
    });
    expect(made.status).toBe(201);
    const token = (await made.json()).data.token as string;
    const spaced = token.replace(/(.{4})/g, '$1 ').trim();
    const basic = `Basic ${Buffer.from(`admin:${spaced}`).toString('base64')}`;
    const me = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Authorization: basic } });
    expect(me.status).toBe(200);

    const list = (await (await send('GET', '/api/v1/auth/app-passwords')).json()).data as Array<Record<string, unknown>>;
    const item = list.find((x) => x.name === 'R6 phone')!;
    expect(item.expired).toBe(false);
    expect(item.expiresAt).toBeTruthy();

    // An application password cannot end the account's application passwords.
    const byBasic = await fetch(`${baseUrl}/api/v1/auth/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Authorization: basic },
      body: JSON.stringify({ endApplicationPasswords: true }),
    });
    expect(byBasic.status).toBe(403);
    // The signed-in browser can, without also changing the password.
    expect((await send('PATCH', '/api/v1/auth/profile', { endApplicationPasswords: true })).status).toBe(200);
    const after = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Authorization: basic } });
    expect(after.status).toBe(401);
  });

  it('logout is audited; delete reassign target is checked even with no content', async () => {
    const other = await loginCookie();
    const out = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: other },
      body: '{}',
    });
    expect(out.status).toBe(200);
    expect(out.headers.get('cache-control')).toContain('no-store');
    const audits = await rawQuery("select action from audit_log where action = 'auth.logout'");
    expect(audits.length).toBeGreaterThanOrEqual(1);

    const created = await send('POST', '/api/v1/users', {
      username: 'gone1',
      email: 'gone1@example.com',
      displayName: 'Gone One',
      password: 'Password123!',
      roleId: 'subscriber',
    });
    const gone = (await created.json()).data.user;
    for (const target of ['no-such-user', gone.id]) {
      const res = await send('DELETE', `/api/v1/users/${gone.id}?reassignTo=${target}`);
      expect(res.status).toBe(400);
      expect(await rawQuery('select id from users where id = ?', [gone.id])).toHaveLength(1);
    }
    expect((await send('DELETE', `/api/v1/users/${gone.id}`)).status).toBe(200);
  });

  it('roles answer in a steady order; passkey list hides credential internals', async () => {
    const roles = (await (await send('GET', '/api/v1/users/roles')).json()).data as {
      items: Array<{ id: string; permissions: string[] }>;
      availablePermissions: Array<{ id: string }>;
    };
    for (const role of roles.items) {
      expect(role.permissions).toEqual([...role.permissions].sort());
    }
    const permIds = roles.availablePermissions.map((p) => p.id);
    expect(permIds).toEqual([...permIds].sort());

    await rawQuery(
      "insert into passkeys (id, user_id, credential_id, public_key_spki, algorithm, counter, name) values ('pk-r6', ?, 'cred-r6', 'AAAA', -7, 3, 'R6 key')",
      [adminId]
    );
    const keys = (await (await send('GET', '/api/v1/auth/passkeys')).json()).data as Array<Record<string, unknown>>;
    const key = keys.find((k) => k.name === 'R6 key')!;
    expect(key).toBeTruthy();
    expect(key).not.toHaveProperty('credentialId');
    expect(key).not.toHaveProperty('counter');
  });
});
