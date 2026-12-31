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

describe('auth/users round 20', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let annId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const call = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = async (res: Response): Promise<any> => res.json();

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r20-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R20', adminUsername: 'owner1', adminEmail: 'o@r20.test', adminPassword: 'Password123' }, false);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    const ann = await call('POST', '/api/v1/users', { username: 'ann', email: 'ann@r20.test', displayName: 'Ann', password: 'Password123', roleId: 'author', status: 'suspended' });
    expect(ann.status).toBe(201);
    annId = (await json(ann)).data.user.id;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('looks up one account exactly by username or email, any letter case', async () => {
    const byName = await call('GET', '/api/v1/users/lookup?username=ANN');
    expect(byName.status).toBe(200);
    expect(byName.headers.get('cache-control')).toContain('no-store');
    const body = await json(byName);
    expect(body.data.user).toMatchObject({ id: annId, username: 'ann', email: 'ann@r20.test', roleId: 'author', status: 'suspended' });
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    const byEmail = await json(await call('GET', '/api/v1/users/lookup?email=ANN%40R20.TEST'));
    expect(byEmail.data.user.id).toBe(annId);
    expect((await call('GET', '/api/v1/users/lookup?username=nobody')).status).toBe(404);
    expect((await call('GET', '/api/v1/users/lookup')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/lookup?username=ann&email=ann%40r20.test')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/lookup?username=no%20spaces')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/lookup?email=not-an-email')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/lookup?username=ann&extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/lookup?username=ann', undefined, false)).status).toBe(401);
  });

  it('validates a new role without writing it', async () => {
    const ok = await call('POST', '/api/v1/users/roles/validate', { name: 'Proof Reader', permissions: ['posts:read', 'posts:read'] });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toContain('no-store');
    expect((await json(ok)).data).toMatchObject({ valid: true, id: 'proof-reader', name: 'Proof Reader', permissions: ['posts:read'] });
    const roles = await json(await call('GET', '/api/v1/users/roles'));
    expect(roles.data.items.some((r: { id: string }) => r.id === 'proof-reader')).toBe(false);
    expect((await call('POST', '/api/v1/users/roles/validate', { id: 'author', name: 'Other' })).status).toBe(409);
    expect((await call('POST', '/api/v1/users/roles/validate', { name: 'author' })).status).toBe(409);
    expect((await call('POST', '/api/v1/users/roles/validate', { name: 'X', permissions: ['nope:perm'] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/validate', { name: 'X', extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/validate', { name: '' })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/validate', { name: 'X' }, false)).status).toBe(401);
  });

  it('reports role usage split by account status', async () => {
    const res = await call('GET', '/api/v1/users/roles/usage');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    const author = body.data.items.find((r: { id: string }) => r.id === 'author');
    expect(author).toMatchObject({ builtIn: true, total: 1, active: 0, suspended: 1, pending: 0, deletable: false });
    expect(author.permissionCount).toBeGreaterThan(0);
    const owner = body.data.items.find((r: { id: string }) => r.id === 'super-admin');
    expect(owner).toMatchObject({ total: 1, active: 1, deletable: false });
    const empty = body.data.items.find((r: { id: string }) => r.id === 'subscriber');
    expect(empty).toMatchObject({ total: 0, deletable: false });
    expect(body.data.totalUsers).toBe(2);
    expect((await call('GET', '/api/v1/users/roles/usage', undefined, false)).status).toBe(401);
  });

  it('lists my own permissions grouped with descriptions', async () => {
    const res = await call('GET', '/api/v1/auth/me/permissions');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.roleId).toBe('super-admin');
    expect(body.data.permissions).toContain('users:manage');
    expect(body.data.permissions).toEqual([...body.data.permissions].sort());
    expect(body.data.count).toBe(body.data.permissions.length);
    expect(body.data.groups.users).toContain('users:manage');
    const entry = body.data.items.find((p: { id: string }) => p.id === 'users:manage');
    expect(typeof entry.description).toBe('string');
    expect((await call('GET', '/api/v1/auth/me/permissions', undefined, false)).status).toBe(401);
  });

  it('clears only my expired sessions and reports the count', async () => {
    const me = await json(await call('GET', '/api/v1/auth/me'));
    await rawQuery(
      "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')",
      ['expired-r20-session', me.data.user.id],
    );
    await rawQuery(
      "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')",
      ['expired-r20-other', annId],
    );
    const res = await call('DELETE', '/api/v1/auth/sessions/expired');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect((await json(res)).data).toMatchObject({ removed: 1 });
    // Current session still works; the other account's row is untouched.
    expect((await call('GET', '/api/v1/auth/me')).status).toBe(200);
    const left = await rawQuery("SELECT id FROM sessions WHERE id LIKE 'expired-r20-%'");
    expect(left.map((r) => String(r.id))).toEqual(['expired-r20-other']);
    expect((await json(await call('DELETE', '/api/v1/auth/sessions/expired'))).data).toMatchObject({ removed: 0 });
    expect((await call('DELETE', '/api/v1/auth/sessions/expired', undefined, false)).status).toBe(401);
  });
});
