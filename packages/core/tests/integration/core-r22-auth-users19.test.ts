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
import { rawQuery, testDialect } from '../helpers/dialect.js';

describe('auth/users round 22', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let ownerId = '';
  let annId = '';
  // Whether the case-only duplicate rows below could be seeded (see beforeAll).
  let usernameDup = true;
  let emailDup = true;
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r22-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R22', adminUsername: 'owner1', adminEmail: 'o@r22.test', adminPassword: 'Password123' }, false);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    ownerId = (await json(await call('GET', '/api/v1/auth/me'))).data.user.id;
    const ann = await call('POST', '/api/v1/users', { username: 'ann', email: 'ann@r22.test', displayName: 'Ann', password: 'Password123', roleId: 'author', status: 'active' });
    expect(ann.status).toBe(201);
    annId = (await json(ann)).data.user.id;
    const role = await call('POST', '/api/v1/users/roles', { id: 'r22-role', name: 'R22 Role', description: 'Preview role', permissions: ['posts:create'] });
    expect(role.status).toBe(201);
    // Legacy/imported rows can clash only in letter case (base create checks
    // the username exactly), which is what the duplicates list must surface.
    // MySQL/MariaDB unique indexes use a case-insensitive collation by
    // default, so there the database itself refuses both rows: that state
    // cannot exist, and the list must simply come back without the group.
    // Only that duplicate-entry refusal is tolerated, and only on MySQL.
    const rows = await rawQuery('SELECT password_hash FROM users WHERE id = ?', [annId]);
    const hash = String(rows[0]?.password_hash);
    const now = new Date().toISOString();
    const seedDup = async (sql: string, clash: string): Promise<boolean> => {
      try {
        await rawQuery(sql, [hash, now, now]);
        return true;
      } catch (err) {
        const e = err as { code?: string; message?: string };
        if (testDialect === 'mysql' && e.code === 'ER_DUP_ENTRY' && e.message?.includes(`'${clash}'`)) return false;
        throw err;
      }
    };
    usernameDup = await seedDup(
      "INSERT INTO users (id, username, email, password_hash, display_name, role_id, status, created_at, updated_at) VALUES ('r22-dup-name', 'ANN', 'ann2@r22.test', ?, 'Ann Two', 'subscriber', 'active', ?, ?)",
      'ANN',
    );
    emailDup = await seedDup(
      "INSERT INTO users (id, username, email, password_hash, display_name, role_id, status, created_at, updated_at) VALUES ('r22-dup-mail', 'annclone', 'Ann@R22.Test', ?, 'Ann Clone', 'subscriber', 'suspended', ?, ?)",
      'Ann@R22.Test',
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

  it('lists accounts that clash only in letter case', async () => {
    const res = await call('GET', '/api/v1/users/duplicates');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    expect(body.data.groupCount).toBe(Number(usernameDup) + Number(emailDup));
    expect(body.data.accountCount).toBe(usernameDup || emailDup ? 1 + Number(usernameDup) + Number(emailDup) : 0);
    expect(body.data.totalUsers).toBe(2 + Number(usernameDup) + Number(emailDup));
    const byField = Object.fromEntries(body.data.items.map((g: { field: string }) => [g.field, g]));
    if (usernameDup) {
      expect(byField.username).toMatchObject({ value: 'ann' });
      expect(byField.username.users.map((u: { username: string }) => u.username).sort()).toEqual(['ANN', 'ann']);
    } else {
      expect(byField.username).toBeUndefined();
    }
    if (emailDup) {
      expect(byField.email).toMatchObject({ value: 'ann@r22.test' });
      expect(byField.email.users).toHaveLength(2);
    } else {
      expect(byField.email).toBeUndefined();
    }
    expect((await call('GET', '/api/v1/users/duplicates?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/duplicates', undefined, false)).status).toBe(401);
  });

  it('previews what deleting a role would involve', async () => {
    const res = await call('GET', '/api/v1/users/roles/r22-role/delete-preview');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.role).toMatchObject({ id: 'r22-role', name: 'R22 Role', isSystem: false });
    expect(body.data).toMatchObject({ userCount: 0, permissionCount: 1, permissions: ['posts:create'], blockers: [], deletable: true, needsReassign: false });
    expect(body.data.usersByStatus).toEqual({ active: 0, suspended: 0, pending: 0 });

    const author = await json(await call('GET', '/api/v1/users/roles/author/delete-preview'));
    expect(author.data.userCount).toBe(1);
    expect(author.data.usersByStatus.active).toBe(1);
    expect(author.data.blockers).toContain('SYSTEM_ROLE');
    expect(author.data.blockers).toContain('ROLE_IN_USE');
    expect(author.data.deletable).toBe(false);
    expect(author.data.needsReassign).toBe(true);

    expect((await call('GET', '/api/v1/users/roles/no-such-role/delete-preview')).status).toBe(404);
    expect((await call('GET', '/api/v1/users/roles/r22-role/delete-preview?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/roles/r22-role/delete-preview', undefined, false)).status).toBe(401);
  });

  it('lists the roles that grant one permission', async () => {
    const res = await call('GET', '/api/v1/users/permissions/users%3Amanage/roles');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.permission.id).toBe('users:manage');
    expect(body.data.roleCount).toBe(body.data.items.length);
    const owner = body.data.items.find((r: { roleId: string }) => r.roleId === 'super-admin');
    expect(owner).toMatchObject({ userCount: 1, activeUserCount: 1 });
    expect(body.data.totalUsers).toBe(body.data.items.reduce((n: number, r: { userCount: number }) => n + r.userCount, 0));
    expect(body.data.items.map((r: { roleId: string }) => r.roleId)).not.toContain('subscriber');

    const custom = await json(await call('GET', '/api/v1/users/permissions/posts%3Acreate/roles'));
    expect(custom.data.items.map((r: { roleId: string }) => r.roleId)).toContain('r22-role');
    expect((await call('GET', '/api/v1/users/permissions/no%3Asuch/roles')).status).toBe(404);
    expect((await call('GET', '/api/v1/users/permissions/users%3Amanage/roles?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/permissions/users%3Amanage/roles', undefined, false)).status).toBe(401);
  });

  it('previews a role change without applying it', async () => {
    const res = await call('POST', `/api/v1/users/${annId}/role-preview`, { roleId: 'editor' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data).toMatchObject({ fromRoleId: 'author', toRoleId: 'editor', sameRole: false, allowed: true, blockers: [] });
    expect(body.data.gained.length).toBeGreaterThan(0);
    expect(body.data.kept.length).toBeGreaterThan(0);
    for (const p of body.data.gained) expect(body.data.kept).not.toContain(p);
    const after = await json(await call('GET', '/api/v1/users?search=ann@r22.test'));
    expect(after.data.items.find((u: { id: string }) => u.id === annId).roleId).toBe('author');

    const same = await json(await call('POST', `/api/v1/users/${annId}/role-preview`, { roleId: 'author' }));
    expect(same.data).toMatchObject({ sameRole: true, gained: [], lost: [], allowed: true });

    const owner = await json(await call('POST', `/api/v1/users/${ownerId}/role-preview`, { roleId: 'subscriber' }));
    expect(owner.data.allowed).toBe(false);
    expect(owner.data.blockers).toContain('LAST_SUPER_ADMIN');
    expect(owner.data.lost).toContain('users:manage');

    expect((await call('POST', `/api/v1/users/${annId}/role-preview`, { roleId: 'no-such-role' })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/no-such-id/role-preview', { roleId: 'editor' })).status).toBe(404);
    expect((await call('POST', `/api/v1/users/${annId}/role-preview`, { roleId: 'editor', extra: 1 })).status).toBe(400);
    expect((await call('POST', `/api/v1/users/${annId}/role-preview`, { roleId: 'editor' }, false)).status).toBe(401);
  });

  it('validates a batch of new accounts without writing any', async () => {
    const res = await call('POST', '/api/v1/users/validate/bulk', {
      items: [
        { username: 'cara', email: 'Cara@R22.Test', displayName: 'Cara', roleId: 'author' },
        { username: 'ANN', email: 'new@r22.test', displayName: 'New', roleId: 'author' },
        { username: 'cara', email: 'cara2@r22.test', displayName: 'Cara Two', roleId: 'author' },
        { username: 'dave', email: 'dave@r22.test', displayName: 'Dave', roleId: 'no-such-role' },
        { username: 'no spaces', email: 'bad', displayName: 'Bad', roleId: 'author' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data).toMatchObject({ total: 5, validCount: 1, invalidCount: 4 });
    expect(body.data.items[0]).toMatchObject({ index: 0, valid: true, username: 'cara', email: 'cara@r22.test', errors: [] });
    expect(body.data.items[1].errors[0]).toMatchObject({ field: 'username', code: 'USER_ALREADY_EXISTS' });
    expect(body.data.items[2].errors[0]).toMatchObject({ field: 'username', code: 'DUPLICATE_IN_BATCH' });
    expect(body.data.items[3].errors[0]).toMatchObject({ field: 'roleId', code: 'ROLE_NOT_FOUND' });
    expect(body.data.items[4].valid).toBe(false);
    expect(body.data.items[4].errors.length).toBeGreaterThan(0);
    const list = await json(await call('GET', '/api/v1/users?search=cara'));
    expect(list.data.total).toBe(0);

    expect((await call('POST', '/api/v1/users/validate/bulk', { items: [] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/validate/bulk', { items: [{ username: 'x1y', email: 'x@r22.test', displayName: 'X', roleId: 'author' }], extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/validate/bulk', { items: [{ username: 'x1y', email: 'x@r22.test', displayName: 'X', roleId: 'author' }] }, false)).status).toBe(401);
  });
});
