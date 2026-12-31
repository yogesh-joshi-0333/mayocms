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
import { rawQuery } from '../helpers/dialect.js';

type Row = { id: string; status: string; code?: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = { success: boolean; data?: Record<string, any>; error?: { code: string } };

describe('core round 9 auth/users 6', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const ids: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };
  const call = (method: string, path: string, body?: unknown, c = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(c ? { Cookie: c } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const json = async (r: Response) =>
    (await r.json()) as Json;
  const login = async (name: string) => {
    const r = await call('POST', '/api/v1/auth/login', { email: name, password: 'Password123' }, '');
    return { status: r.status, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0]! };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r9-auth-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    delete process.env.MAYO_SECRET_KEY;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await call('POST', '/api/v1/setup/install', { siteTitle: 'R9', adminUsername: 'admin', adminEmail: 'a@r9.test', adminPassword: 'Password123' }, '')).status).toBe(200);
    cookie = (await login('admin')).cookie;
    expect(cookie).toContain('mayo_session=');
    for (const [name, roleId] of [['ann', 'author'], ['bob', 'author'], ['sub', 'subscriber']] as const) {
      const created = await json(await call('POST', '/api/v1/users', { username: name, email: `${name}@r9.test`, displayName: name, password: 'Password123', roleId }));
      ids[name] = created.data!.user.id;
    }
    const me = await json(await call('GET', '/api/v1/auth/me'));
    ids.admin = me.data!.user.id;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    if (prev.secret === undefined) delete process.env.MAYO_SECRET_KEY; else process.env.MAYO_SECRET_KEY = prev.secret;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('bulk suspend/activate/set-role reports per row, ends sessions, protects self and last super-admin', async () => {
    const ann = await login('ann');
    expect(ann.status).toBe(200);
    const res = await call('POST', '/api/v1/users/bulk', {
      action: 'suspend',
      ids: [ids.ann, ids.ann, ids.admin, 'missing-id', ids.sub],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data).toMatchObject({ action: 'suspend', updated: 2, skipped: 1, errors: 1 });
    expect((body.data!.rows as Row[]).map((r) => r.code ?? r.status)).toEqual([
      'updated', 'SELF_NOT_ALLOWED', 'USER_NOT_FOUND', 'updated',
    ]);
    // Suspended: old session dead and fresh sign-in refused.
    expect((await call('GET', '/api/v1/auth/me', undefined, ann.cookie)).status).toBe(401);
    expect((await login('ann')).status).not.toBe(200);
    // Again: already suspended is a skip, not an error.
    const again = await json(await call('POST', '/api/v1/users/bulk', { action: 'suspend', ids: [ids.ann] }));
    expect(again.data).toMatchObject({ updated: 0, skipped: 1, errors: 0 });
    expect(again.data!.rows[0].code).toBe('ALREADY_SUSPENDED');
    // Activate only ann; set-role bob+sub to editor; bounds and guards.
    expect((await json(await call('POST', '/api/v1/users/bulk', { action: 'activate', ids: [ids.ann] }))).data)
      .toMatchObject({ updated: 1 });
    expect((await login('ann')).status).toBe(200);
    const role = await json(await call('POST', '/api/v1/users/bulk', { action: 'set-role', roleId: 'editor', ids: [ids.bob, ids.sub, ids.admin] }));
    expect(role.data).toMatchObject({ updated: 2, skipped: 1, errors: 0 });
    expect((await call('POST', '/api/v1/users/bulk', { action: 'set-role', ids: [ids.bob] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/bulk', { action: 'suspend', ids: [] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/bulk', { action: 'suspend', ids: Array.from({ length: 101 }, (_, i) => `x${i}`) })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/bulk', { action: 'suspend', ids: [ids.bob] }, '')).status).toBe(401);
    const subLogin = await login('sub'); // sub is suspended, so use bob (editor, no users:manage)
    expect(subLogin.status).not.toBe(200);
    const bob = await login('bob');
    expect((await call('POST', '/api/v1/users/bulk', { action: 'suspend', ids: [ids.ann] }, bob.cookie)).status).toBe(403);
  });

  it('cloning a role copies permissions under a fresh id and refuses super-admin', async () => {
    const res = await call('POST', '/api/v1/users/roles/editor/clone', {});
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.data!.id).toBe('editor-copy');
    expect(body.data!.name).toContain('copy');
    expect(body.data!.isSystem).toBe(false);
    expect(body.data!.userCount).toBe(0);
    const roles = await json(await call('GET', '/api/v1/users/roles'));
    const editor = roles.data!.items.find((r: { id: string }) => r.id === 'editor');
    expect([...body.data!.permissions].sort()).toEqual([...editor.permissions].sort());
    const second = await json(await call('POST', '/api/v1/users/roles/editor/clone', { name: 'Newsroom' }));
    expect(second.data!.id).toBe('newsroom');
    expect((await call('POST', '/api/v1/users/roles/editor/clone', { id: 'newsroom' })).status).toBe(409);
    expect((await call('POST', '/api/v1/users/roles/super-admin/clone', {})).status).toBe(403);
    expect((await call('POST', '/api/v1/users/roles/nope/clone', {})).status).toBe(404);
    expect((await call('POST', '/api/v1/users/roles/editor/clone', {}, '')).status).toBe(401);
  });

  it('renaming own application password and passkey works; other people\'s answer 404', async () => {
    const created = await json(await call('POST', '/api/v1/auth/app-passwords', { name: 'Phone', password: 'Password123' }));
    const apId = created.data!.id as string;
    const other = await json(await call('POST', '/api/v1/auth/app-passwords', { name: 'Laptop', password: 'Password123' }));
    const renamed = await json(await call('PATCH', `/api/v1/auth/app-passwords/${apId}`, { name: ' laptop ' }));
    expect(renamed.data).toMatchObject({ id: apId, name: 'laptop', duplicateName: true });
    expect((await call('PATCH', `/api/v1/auth/app-passwords/${apId}`, { name: '  ' })).status).toBe(400);
    const bob = await login('bob');
    expect((await call('PATCH', `/api/v1/auth/app-passwords/${apId}`, { name: 'Stolen' }, bob.cookie)).status).toBe(404);
    expect(other.data!.id).toBeTruthy();

    await rawQuery(
      "INSERT INTO passkeys (id, user_id, credential_id, public_key_spki, algorithm, counter, name, created_at) VALUES (?, ?, ?, ?, -7, 0, ?, ?)",
      ['pk-r9', ids.admin, 'cred-r9', 'AAAA', 'Old key', new Date().toISOString()],
    );
    const pk = await json(await call('PATCH', '/api/v1/auth/passkeys/pk-r9', { name: 'Desk key' }));
    expect(pk.data).toMatchObject({ id: 'pk-r9', name: 'Desk key' });
    expect((await call('PATCH', '/api/v1/auth/passkeys/pk-r9', { name: 'Stolen' }, bob.cookie)).status).toBe(404);
    const list = await json(await call('GET', '/api/v1/auth/passkeys'));
    expect(list.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'pk-r9', name: 'Desk key' })]));
  });

  it('security summary counts sign-in methods without secrets', async () => {
    const res = await call('GET', '/api/v1/auth/security-summary');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data).toMatchObject({
      twoFactorEnabled: false,
      recoveryCodesRemaining: 0,
      passkeys: 1,
      applicationPasswords: { total: 2, live: 2, expired: 0 },
    });
    expect(body.data!.sessions).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(body.data)).not.toMatch(/token|secret|hash/i);
    expect((await call('GET', '/api/v1/auth/security-summary', undefined, '')).status).toBe(401);
  });
});
