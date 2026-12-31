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

describe('auth/users round 23', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let ownerId = '';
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r23-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R23', adminUsername: 'owner1', adminEmail: 'o@r23.test', adminPassword: 'Password123' }, false);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    ownerId = (await json(await call('GET', '/api/v1/auth/me'))).data.user.id;
    const ann = await call('POST', '/api/v1/users', { username: 'ann', email: 'ann@r23.test', displayName: 'Ann', password: 'Password123', roleId: 'author', status: 'active' });
    expect(ann.status).toBe(201);
    annId = (await json(ann)).data.user.id;
    // A pending account from 10 days ago with an expired invite token, and a
    // fresh pending account with no token: stale-pending must split them.
    const rows = await rawQuery('SELECT password_hash FROM users WHERE id = ?', [annId]);
    const hash = String(rows[0]?.password_hash);
    const old = new Date(Date.now() - 10 * 86400000).toISOString();
    const now = new Date().toISOString();
    await rawQuery(
      "INSERT INTO users (id, username, email, password_hash, display_name, role_id, status, created_at, updated_at) VALUES ('r23-stale', 'stale1', 'stale@r23.test', ?, 'Stale', 'subscriber', 'pending', ?, ?)",
      [hash, old, old],
    );
    await rawQuery(
      "INSERT INTO users (id, username, email, password_hash, display_name, role_id, status, created_at, updated_at) VALUES ('r23-fresh', 'fresh1', 'fresh@r23.test', ?, 'Fresh', 'subscriber', 'pending', ?, ?)",
      [hash, now, now],
    );
    await rawQuery(
      "INSERT INTO password_reset_tokens (id, user_id, token_hash, purpose, expires_at, used_at, created_at) VALUES ('r23-tok', 'r23-stale', 'r23-token-hash', 'password_reset', ?, NULL, ?)",
      [new Date(Date.now() - 3 * 86400000).toISOString(), old],
    );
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

  it('reports account and role link integrity', async () => {
    const res = await call('GET', '/api/v1/users/integrity');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    expect(body.data.healthy).toBe(true);
    expect(body.data).toMatchObject({ missingRoleUsers: [], unknownRoleLinks: [], unknownPermissionLinks: [], problemCount: 0 });
    expect(body.data.counts.users).toBe(4);
    expect(body.data.counts.roles).toBeGreaterThanOrEqual(6);
    expect(body.data.counts.rolePermissionLinks).toBeGreaterThan(0);
    expect((await call('GET', '/api/v1/users/integrity?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/integrity', undefined, false)).status).toBe(401);
  });

  it('previews a status change without applying it', async () => {
    const res = await call('POST', `/api/v1/users/${annId}/status-preview`, { status: 'suspended' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data).toMatchObject({ from: 'active', to: 'suspended', sameStatus: false, allowed: true, blockers: [], warnings: [] });
    expect(body.data.user).toMatchObject({ id: annId, username: 'ann', roleId: 'author' });
    expect(typeof body.data.activeSessions).toBe('number');

    const same = await json(await call('POST', `/api/v1/users/${annId}/status-preview`, { status: 'active' }));
    expect(same.data).toMatchObject({ sameStatus: true, allowed: true });

    const owner = await json(await call('POST', `/api/v1/users/${ownerId}/status-preview`, { status: 'suspended' }));
    expect(owner.data.allowed).toBe(false);
    expect(owner.data.blockers).toContain('LAST_SUPER_ADMIN');
    expect(owner.data.warnings).toContain('SELF_LOCKOUT');

    expect((await call('POST', '/api/v1/users/no-such/status-preview', { status: 'active' })).status).toBe(404);
    expect((await call('POST', `/api/v1/users/${annId}/status-preview`, { status: 'gone' })).status).toBe(400);
    expect((await call('POST', `/api/v1/users/${annId}/status-preview`, { status: 'active', extra: 1 })).status).toBe(400);
    expect((await call('POST', `/api/v1/users/${annId}/status-preview`, { status: 'active' }, false)).status).toBe(401);
    // Nothing was applied.
    const list = await json(await call('GET', '/api/v1/users?search=ann'));
    expect(list.data.items[0].status).toBe('active');
  });

  it('answers the role permission matrix', async () => {
    const res = await call('GET', '/api/v1/users/roles/matrix');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    const roleIds = body.data.roles.map((r: { id: string }) => r.id);
    expect(roleIds).toContain('super-admin');
    expect(roleIds).toContain('author');
    const manage = body.data.permissions.find((p: { id: string }) => p.id === 'users:manage');
    expect(manage).toBeTruthy();
    expect(manage.grantedBy).toContain('super-admin');
    expect(manage.grantedBy).not.toContain('author');
    expect(manage.roleCount).toBe(manage.grantedBy.length);
    expect(body.data.permissionCount).toBe(body.data.permissions.length);
    expect(body.data.roleCount).toBe(body.data.roles.length);
    for (const role of body.data.roles) {
      expect(role.permissionCount).toBe(
        body.data.permissions.filter((p: { grantedBy: string[] }) => p.grantedBy.includes(role.id)).length,
      );
    }
    expect((await call('GET', '/api/v1/users/roles/matrix?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/roles/matrix', undefined, false)).status).toBe(401);
  });

  it('lists stale pending accounts with invite token state', async () => {
    const res = await call('GET', '/api/v1/users/stale-pending');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.days).toBe(7);
    expect(body.data.total).toBe(1);
    expect(body.data.items[0]).toMatchObject({ id: 'r23-stale', username: 'stale1', status: 'pending', inviteState: 'expired' });
    expect(body.data.items[0].ageDays).toBeGreaterThanOrEqual(9);
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    expect(JSON.stringify(body)).not.toContain('r23-token-hash');

    const wide = await json(await call('GET', '/api/v1/users/stale-pending?days=0'));
    expect(wide.data.total).toBe(2);
    const fresh = wide.data.items.find((u: { id: string }) => u.id === 'r23-fresh');
    expect(fresh.inviteState).toBe('none');

    expect((await call('GET', '/api/v1/users/stale-pending?days=999')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/stale-pending?days=abc')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/stale-pending?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/stale-pending', undefined, false)).status).toBe(401);
  });

  it('previews a bulk status change per account', async () => {
    const res = await call('POST', '/api/v1/users/status-preview/bulk', {
      ids: [annId, ownerId, 'no-such-user', annId],
      status: 'suspended',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data).toMatchObject({ status: 'suspended', total: 4, allowedCount: 1, blockedCount: 3 });
    expect(body.data.items[0]).toMatchObject({ id: annId, allowed: true, from: 'active' });
    expect(body.data.items[1].blockers).toContain('LAST_SUPER_ADMIN');
    expect(body.data.items[2].blockers).toContain('USER_NOT_FOUND');
    expect(body.data.items[3].blockers).toContain('DUPLICATE_IN_BATCH');

    expect((await call('POST', '/api/v1/users/status-preview/bulk', { ids: [], status: 'active' })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/status-preview/bulk', { ids: [annId], status: 'active', extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/status-preview/bulk', { ids: [annId], status: 'active' }, false)).status).toBe(401);
  });
});
