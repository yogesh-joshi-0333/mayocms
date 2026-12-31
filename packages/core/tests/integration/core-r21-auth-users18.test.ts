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

describe('auth/users round 21', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let ownerId = '';
  let annId = '';
  let bobId = '';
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r21-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R21', adminUsername: 'owner1', adminEmail: 'o@r21.test', adminPassword: 'Password123' }, false);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    ownerId = (await json(await call('GET', '/api/v1/auth/me'))).data.user.id;
    const ann = await call('POST', '/api/v1/users', { username: 'ann', email: 'ann@r21.test', displayName: 'Ann', password: 'Password123', roleId: 'author', status: 'active' });
    expect(ann.status).toBe(201);
    annId = (await json(ann)).data.user.id;
    const bob = await call('POST', '/api/v1/users', { username: 'bob', email: 'bob@other.test', displayName: 'Bob', password: 'Password123', roleId: 'subscriber', status: 'suspended' });
    expect(bob.status).toBe(201);
    bobId = (await json(bob)).data.user.id;
    const now = new Date().toISOString();
    await rawQuery(
      "INSERT INTO posts (id, post_type_slug, title, slug, status, author_id, content_blocks, created_at, updated_at) VALUES ('r21-post', 'post', 'Hello', 'r21-hello', 'draft', ?, '[]', ?, ?)",
      [annId, now, now],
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

  it('validates a new account without writing it', async () => {
    const ok = await call('POST', '/api/v1/users/validate', { username: 'cara', email: 'Cara@R21.Test', displayName: 'Cara', roleId: 'author' });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toContain('no-store');
    expect((await json(ok)).data).toMatchObject({ valid: true, username: 'cara', email: 'cara@r21.test', displayName: 'Cara', roleId: 'author', status: 'active' });
    const list = await json(await call('GET', '/api/v1/users?search=cara'));
    expect(list.data.total).toBe(0);
    const dupName = await call('POST', '/api/v1/users/validate', { username: 'ANN', email: 'new@r21.test', displayName: 'New', roleId: 'author' });
    expect(dupName.status).toBe(409);
    expect((await json(dupName)).error).toMatchObject({ code: 'USER_ALREADY_EXISTS', details: { field: 'username' } });
    const dupMail = await call('POST', '/api/v1/users/validate', { username: 'newperson', email: 'ANN@R21.TEST', displayName: 'New', roleId: 'author' });
    expect(dupMail.status).toBe(409);
    expect((await json(dupMail)).error.details).toMatchObject({ field: 'email' });
    expect((await call('POST', '/api/v1/users/validate', { username: 'newperson', email: 'n@r21.test', displayName: 'New', roleId: 'no-such-role' })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/validate', { username: 'no spaces', email: 'n@r21.test', displayName: 'New', roleId: 'author' })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/validate', { username: 'newperson', email: 'n@r21.test', displayName: 'New', roleId: 'author', extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/validate', { username: 'newperson', email: 'n@r21.test', displayName: 'New', roleId: 'author' }, false)).status).toBe(401);
  });

  it('summarises accounts by email domain and status', async () => {
    const res = await call('GET', '/api/v1/users/email-domains');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.totalUsers).toBe(3);
    expect(body.data.domainCount).toBe(2);
    expect(body.data.items[0]).toMatchObject({ domain: 'r21.test', total: 2, active: 2, suspended: 0, pending: 0 });
    expect(body.data.items[1]).toMatchObject({ domain: 'other.test', total: 1, active: 0, suspended: 1, pending: 0 });
    expect((await call('GET', '/api/v1/users/email-domains?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/email-domains', undefined, false)).status).toBe(401);
  });

  it('lists permissions granted to no role', async () => {
    await rawQuery("INSERT INTO permissions (id, description) VALUES ('zztest:unused', 'A test permission nobody holds')");
    const res = await call('GET', '/api/v1/users/permissions/unused');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.items).toContainEqual({ id: 'zztest:unused', description: 'A test permission nobody holds' });
    expect(body.data.unusedCount).toBe(body.data.items.length);
    expect(body.data.totalPermissions).toBe(body.data.usedCount + body.data.unusedCount);
    expect(body.data.items.map((p: { id: string }) => p.id)).not.toContain('users:manage');
    expect((await call('GET', '/api/v1/users/permissions/unused?extra=1')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/permissions/unused', undefined, false)).status).toBe(401);
  });

  it('previews what deleting an account would involve', async () => {
    const res = await call('GET', `/api/v1/users/${annId}/delete-preview`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.user).toMatchObject({ id: annId, username: 'ann', roleId: 'author', status: 'active' });
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    expect(body.data.owned).toMatchObject({ posts: 1, revisions: 0, media: 0, total: 1 });
    expect(body.data.credentials).toMatchObject({ sessions: 0, applicationPasswords: 0, passkeys: 0 });
    expect(body.data.blockers).toEqual(['USER_HAS_CONTENT']);
    expect(body.data.deletableWithoutReassign).toBe(false);
    expect(body.data.needsReassign).toBe(true);

    const self = await json(await call('GET', `/api/v1/users/${ownerId}/delete-preview`));
    expect(self.data.blockers).toContain('CANNOT_DELETE_SELF');
    expect(self.data.blockers).toContain('LAST_SUPER_ADMIN');
    expect(self.data.credentials.sessions).toBeGreaterThanOrEqual(1);

    const bob = await json(await call('GET', `/api/v1/users/${bobId}/delete-preview`));
    expect(bob.data.blockers).toEqual([]);
    expect(bob.data.deletableWithoutReassign).toBe(true);

    expect((await call('GET', '/api/v1/users/no-such-id/delete-preview')).status).toBe(404);
    expect((await call('GET', `/api/v1/users/${annId}/delete-preview?extra=1`)).status).toBe(400);
    expect((await call('GET', `/api/v1/users/${annId}/delete-preview`, undefined, false)).status).toBe(401);
  });

  it('transfers owned content to another active account without deleting anyone', async () => {
    expect((await call('POST', `/api/v1/users/${annId}/transfer-content`, { toUserId: annId })).status).toBe(400);
    expect((await call('POST', `/api/v1/users/${annId}/transfer-content`, { toUserId: bobId })).status).toBe(409);
    expect((await call('POST', `/api/v1/users/${annId}/transfer-content`, { toUserId: 'no-such-id' })).status).toBe(404);
    expect((await call('POST', '/api/v1/users/no-such-id/transfer-content', { toUserId: ownerId })).status).toBe(404);
    expect((await call('POST', `/api/v1/users/${annId}/transfer-content`, { toUserId: ownerId, extra: 1 })).status).toBe(400);
    expect((await call('POST', `/api/v1/users/${annId}/transfer-content`, { toUserId: ownerId }, false)).status).toBe(401);

    const res = await call('POST', `/api/v1/users/${annId}/transfer-content`, { toUserId: ownerId });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect((await json(res)).data).toMatchObject({ fromUserId: annId, toUserId: ownerId, moved: { posts: 1, revisions: 0, media: 0, total: 1 } });

    const annAfter = await json(await call('GET', `/api/v1/users/${annId}/delete-preview`));
    expect(annAfter.data.owned.total).toBe(0);
    expect(annAfter.data.deletableWithoutReassign).toBe(true);
    const rows = await rawQuery("SELECT author_id FROM posts WHERE id = 'r21-post'");
    expect(String(rows[0]?.author_id)).toBe(ownerId);
    // Ann still exists and a second transfer moves nothing.
    const again = await json(await call('POST', `/api/v1/users/${annId}/transfer-content`, { toUserId: ownerId }));
    expect(again.data.moved.total).toBe(0);
  });
});
