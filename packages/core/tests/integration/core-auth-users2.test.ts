import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { createApplicationPassword, MAX_APPLICATION_PASSWORDS } from '../../src/server/services/auth/app-passwords.js';
import { registerPasskeyCredential, MAX_PASSKEYS_PER_USER } from '../../src/server/services/auth/passkey-service.js';
import { passkeys } from '../../src/server/db/schema.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { rawQuery } from '../helpers/dialect.js';

// Round-3 auth/users: the access matrix skips /auth/*, so the guard table for
// those routes is proved here (visitor / subscriber / application password),
// plus credential caps, input bounds, single user/role reads and the
// delete-user reassign guard.
describe('core auth/users round 3', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let appBasic = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(who === 'app' ? { Authorization: appBasic } : cookies[who] ? { Cookie: cookies[who] } : {}),
      },
      body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    let json: { data?: { user?: Record<string, unknown>; token?: string; id?: string; permissions?: string[] }; error?: { code?: string } } | null = null;
    try { json = JSON.parse(text); } catch { /* plain body */ }
    return { status: res.status, json, headers: res.headers };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookies[who]).toBeTruthy();
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r3-auth-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    resetLoginRateLimits();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('', 'POST', '/setup/install', {
      siteTitle: 'R3', adminUsername: 'owner', adminEmail: 'owner@r3.test', adminPassword: 'Password123!',
    });
    await login('owner', 'owner@r3.test', 'Password123!');
    for (const [name, roleId, status] of [
      ['sub', 'subscriber', 'active'],
      ['writer', 'author', 'active'],
      ['sleepy', 'author', 'suspended'],
      ['heir', 'editor', 'active'],
    ] as const) {
      const r = await call('owner', 'POST', '/users', {
        username: name, email: `${name}@r3.test`, displayName: name, password: 'Password123!', roleId, status,
      });
      expect(r.status).toBe(201);
      ids[name] = r.json.data.user.id;
    }
    await login('sub', 'sub@r3.test', 'Password123!');
    const ap = await call('sub', 'POST', '/auth/app-passwords', { name: 'probe', password: 'Password123!' });
    expect(ap.status).toBe(201);
    appBasic = `Basic ${Buffer.from(`sub:${ap.json.data.token}`).toString('base64')}`;
  });

  afterAll(async () => {
    closeDatabase();
    resetRateLimiters();
    resetLoginRateLimits();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('visitor is denied every guarded /auth route; subscriber reaches only own-account reads', async () => {
    const guarded: Array<[string, string]> = [
      ['GET', '/auth/me'], ['GET', '/auth/totp'], ['POST', '/auth/totp/setup'], ['POST', '/auth/totp/enable'],
      ['POST', '/auth/totp/recovery-codes'], ['POST', '/auth/totp/disable'],
      ['GET', '/auth/sessions'], ['DELETE', '/auth/sessions'], ['DELETE', '/auth/sessions/x'],
      ['GET', '/auth/login-history'],
      ['GET', '/auth/app-passwords'], ['POST', '/auth/app-passwords'], ['DELETE', '/auth/app-passwords/x'],
      ['GET', '/auth/passkeys'], ['POST', '/auth/passkeys/register/options'],
      ['POST', '/auth/passkeys/register/verify'], ['DELETE', '/auth/passkeys/x'],
      ['POST', '/auth/email'], ['PATCH', '/auth/profile'],
    ];
    for (const [method, path] of guarded) {
      expect((await call('', method, path)).status, `${method} ${path} visitor`).toBe(401);
    }
    for (const path of ['/auth/me', '/auth/totp', '/auth/sessions', '/auth/login-history', '/auth/app-passwords', '/auth/passkeys']) {
      expect((await call('sub', 'GET', path)).status, `GET ${path} subscriber`).toBe(200);
    }
    // User administration and privacy stay behind users:manage / super-admin.
    for (const [method, path] of [
      ['GET', '/users'], ['GET', '/users/roles'], ['POST', '/users/privacy/export'], ['POST', '/users/privacy/erase'],
    ] as const) {
      expect((await call('sub', method, path, { email: 'sub@r3.test', confirm: true })).status, `${method} ${path} subscriber`).toBe(403);
    }
  });

  it('an application password cannot manage credentials or change the account password/email', async () => {
    expect((await call('app', 'GET', '/auth/me')).status).toBe(200);
    for (const [method, path, body] of [
      ['POST', '/auth/app-passwords', { name: 'x', password: 'Password123!' }],
      ['DELETE', '/auth/app-passwords/x', undefined],
      ['POST', '/auth/passkeys/register/options', { password: 'Password123!' }],
      ['POST', '/auth/passkeys/register/verify', {}],
      ['DELETE', '/auth/passkeys/x', undefined],
      ['POST', '/auth/totp/setup', { password: 'Password123!' }],
      ['POST', '/auth/totp/disable', { password: 'Password123!' }],
      ['DELETE', '/auth/sessions', undefined],
      ['POST', '/auth/email', { email: 'new@r3.test', password: 'Password123!' }],
      ['PATCH', '/auth/profile', { currentPassword: 'Password123!', newPassword: 'Password456!' }],
    ] as const) {
      expect((await call('app', method, path, body)).status, `${method} ${path} app-password`).toBe(403);
    }
  });

  it('single user and role reads exist for managers, 404 plainly, and stay closed to subscribers', async () => {
    const one = await call('owner', 'GET', `/users/${ids.sub}`);
    expect(one.status).toBe(200);
    expect(one.json.data.user).toMatchObject({ username: 'sub', email: 'sub@r3.test', roleId: 'subscriber' });
    expect(one.json.data.user.passwordHash).toBeUndefined();
    expect((await call('owner', 'GET', '/users/no-such-id')).status).toBe(404);
    const role = await call('owner', 'GET', '/users/roles/editor');
    expect(role.status).toBe(200);
    expect(role.json.data.id).toBe('editor');
    expect(role.json.data.permissions).toContain('posts:create');
    expect((await call('owner', 'GET', '/users/roles/nope')).status).toBe(404);
    expect((await call('sub', 'GET', `/users/${ids.sub}`)).status).toBe(403);
    expect((await call('sub', 'GET', '/users/roles/editor')).status).toBe(403);
    expect((await call('', 'GET', `/users/${ids.sub}`)).status).toBe(401);
  });

  it('oversized public credential payloads answer 400, not a lookup', async () => {
    expect((await call('', 'POST', '/auth/verify-email', { token: 'x'.repeat(600) })).status).toBe(400);
    const big = 'A'.repeat(70_000);
    expect((await call('', 'POST', '/auth/passkeys/login/verify', {
      credentialId: big, clientDataJSON: big, authenticatorData: big, signature: big,
    })).status).toBe(400);
    // Bounds on admin inputs too: permission lists and email addresses.
    expect((await call('owner', 'POST', '/users/roles', {
      name: 'Too many', permissions: Array.from({ length: 201 }, (_, i) => `perm:${i}`),
    })).status).toBe(400);
    expect((await call('owner', 'POST', '/users/invite', {
      email: `${'a'.repeat(250)}@r3.test`, roleId: 'subscriber',
    })).status).toBe(400);
    expect((await call('sub', 'PATCH', '/auth/profile', {})).status).toBe(400);
  });

  it('credential caps: application passwords and passkeys per account', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    for (let i = 1; i < MAX_APPLICATION_PASSWORDS; i++) {
      await createApplicationPassword(db, ids.sub!, `seed-${i}`);
    }
    const over = await call('sub', 'POST', '/auth/app-passwords', { name: 'one-too-many', password: 'Password123!' });
    expect(over.status).toBe(409);
    await expect(createApplicationPassword(db, ids.sub!, 'direct')).rejects.toMatchObject({ httpStatus: 409 });

    const now = new Date().toISOString();
    for (let i = 0; i < MAX_PASSKEYS_PER_USER; i++) {
      await execRun(db.insert(passkeys).values({
        id: `pk-${i}`, userId: ids.sub!, name: `key-${i}`, credentialId: `cred-${i}`,
        publicKeySpki: 'x', algorithm: -7, counter: 0, createdAt: now,
      }));
    }
    await expect(registerPasskeyCredential(db, {
      userId: ids.sub!, name: 'extra', clientDataJSON: 'e30', attestationObject: 'e30',
    })).rejects.toMatchObject({ code: 'PASSKEY_LIMIT', httpStatus: 409 });
  });

  it('deleting a user only hands content to an active account', async () => {
    const now = new Date().toISOString();
    await rawQuery(
      "INSERT INTO posts (id, post_type_slug, title, slug, status, author_id, content_blocks, created_at, updated_at) VALUES ('r3-post', 'post', 'Hi', 'r3-post', 'draft', ?, '[]', ?, ?)",
      [ids.writer, now, now],
    );
    expect((await call('owner', 'DELETE', `/users/${ids.writer}`)).status).toBe(409);
    const toSuspended = await call('owner', 'DELETE', `/users/${ids.writer}?reassignTo=${ids.sleepy}`);
    expect(toSuspended.status).toBe(409);
    expect(toSuspended.json.error.code).toBe('REASSIGN_TARGET_INACTIVE');
    const toActive = await call('owner', 'DELETE', `/users/${ids.writer}?reassignTo=${ids.heir}`);
    expect(toActive.status).toBe(200);
    const rows = await rawQuery("SELECT author_id AS a FROM posts WHERE id = 'r3-post'");
    expect(rows[0]?.a).toBe(ids.heir);
  });

  it('privacy erase answer is never stored by caches', async () => {
    const r = await call('owner', 'POST', '/users/privacy/erase', { email: 'nobody@r3.test', confirm: true });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
  });
});
