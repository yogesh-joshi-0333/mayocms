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

describe('auth/users round 19', () => {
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r19-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R19', adminUsername: 'owner1', adminEmail: 'o@r19.test', adminPassword: 'Password123' }, false);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    const ann = await call('POST', '/api/v1/users', { username: 'ann', email: 'ann@r19.test', displayName: 'ann', password: 'Password123', roleId: 'author' });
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

  it('imports roles from an export file, dry-run first, built-ins skipped', async () => {
    const file = {
      roles: [
        { id: 'author', name: 'Author', description: 'x', builtIn: true, permissions: ['posts:read'] },
        { id: 'reviewer', name: 'Reviewer', description: 'Checks drafts', builtIn: false, permissions: ['posts:read', 'comments:moderate'] },
        { name: 'Shop Helper', permissions: ['posts:read'] },
      ],
    };
    const dry = await json(await call('POST', '/api/v1/users/roles/import', { ...file, dryRun: true }));
    expect(dry.data).toMatchObject({ dryRun: true, created: ['reviewer', 'shop-helper'], updated: [] });
    expect(dry.data.skipped).toEqual([{ id: 'author', reason: 'built-in' }]);
    // Dry run wrote nothing.
    const before = await json(await call('GET', '/api/v1/users/roles'));
    expect(before.data.items.some((r: { id: string }) => r.id === 'reviewer')).toBe(false);

    const done = await call('POST', '/api/v1/users/roles/import', file);
    expect(done.status).toBe(201);
    expect(done.headers.get('cache-control')).toContain('no-store');
    expect((await json(done)).data).toMatchObject({ dryRun: false, created: ['reviewer', 'shop-helper'] });
    const after = await json(await call('GET', '/api/v1/users/roles'));
    const reviewer = after.data.items.find((r: { id: string }) => r.id === 'reviewer');
    expect(reviewer.permissions.sort()).toEqual(['comments:moderate', 'posts:read']);

    // Again without overwrite: existing custom roles are skipped, not changed.
    const again = await json(await call('POST', '/api/v1/users/roles/import', {
      roles: [{ id: 'reviewer', name: 'Reviewer 2', permissions: ['posts:read'] }],
    }));
    expect(again.data).toMatchObject({ created: [], updated: [], skipped: [{ id: 'reviewer', reason: 'exists' }] });

    // With overwrite the custom role follows the file; built-ins still never change.
    const over = await json(await call('POST', '/api/v1/users/roles/import', {
      overwrite: true,
      roles: [
        { id: 'reviewer', name: 'Reviewer 2', description: 'Now smaller', permissions: ['posts:read'] },
        { id: 'author', name: 'Hacked', permissions: [] },
      ],
    }));
    expect(over.data).toMatchObject({ updated: ['reviewer'], skipped: [{ id: 'author', reason: 'built-in' }] });
    const final = await json(await call('GET', '/api/v1/users/roles'));
    expect(final.data.items.find((r: { id: string }) => r.id === 'reviewer')).toMatchObject({ name: 'Reviewer 2', permissions: ['posts:read'] });
    expect(final.data.items.find((r: { id: string }) => r.id === 'author').name).not.toBe('Hacked');
  });

  it('refuses a bad roles file as a whole, writing nothing', async () => {
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [{ name: 'X', permissions: ['nope:perm'] }] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [{ id: 'dup', name: 'A' }, { id: 'dup', name: 'B' }] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [{ id: 'Bad Id', name: 'A' }] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [{ name: 'A', extra: 1 }] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [{ name: 'A' }], extra: 1 })).status).toBe(400);
    // Name already used by a different role id.
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [{ id: 'other-id', name: 'reviewer 2' }] })).status).toBe(409);
    const roles = await json(await call('GET', '/api/v1/users/roles'));
    expect(roles.data.items.some((r: { id: string }) => r.id === 'dup' || r.id === 'other-id')).toBe(false);
    expect((await call('POST', '/api/v1/users/roles/import', { roles: [{ name: 'A' }] }, false)).status).toBe(401);
  });

  it('lists one person effective permissions, grouped', async () => {
    const res = await call('GET', `/api/v1/users/${annId}/permissions`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data).toMatchObject({ userId: annId, username: 'ann', roleId: 'author' });
    expect(body.data.permissions).toContain('posts:create');
    expect(body.data.permissions).toEqual([...body.data.permissions].sort());
    expect(body.data.groups.posts).toContain('posts:create');
    expect(body.data.count).toBe(body.data.permissions.length);
    expect(JSON.stringify(body)).not.toContain('ann@r19.test');
    expect((await call('GET', '/api/v1/users/missing/permissions')).status).toBe(404);
    expect((await call('GET', `/api/v1/users/${annId}/permissions`, undefined, false)).status).toBe(401);
  });

  it('suggests free usernames near a taken one', async () => {
    const body = await json(await call('GET', '/api/v1/users/username-suggestions?username=ann&count=3'));
    expect(body.data.username).toBe('ann');
    expect(body.data.available).toBe(false);
    expect(body.data.suggestions).toHaveLength(3);
    expect(body.data.suggestions).not.toContain('ann');
    for (const s of body.data.suggestions) expect(s).toMatch(/^[a-zA-Z0-9_-]{3,30}$/);
    const free = await json(await call('GET', '/api/v1/users/username-suggestions?username=fresh-name'));
    expect(free.data).toMatchObject({ available: true, suggestions: [] });
    expect((await call('GET', '/api/v1/users/username-suggestions')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/username-suggestions?username=no%20spaces')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/username-suggestions?username=ann&count=99')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/username-suggestions?username=ann', undefined, false)).status).toBe(401);
  });

  it('checks many usernames and emails at once', async () => {
    const res = await call('POST', '/api/v1/users/availability/bulk', {
      usernames: ['ANN', 'fresh-name', 'ann'],
      emails: ['O@R19.TEST', 'new@r19.test'],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    expect(body.data.usernames).toEqual([
      { value: 'ANN', available: false },
      { value: 'fresh-name', available: true },
    ]);
    expect(body.data.emails).toEqual([
      { value: 'o@r19.test', available: false },
      { value: 'new@r19.test', available: true },
    ]);
    expect((await call('POST', '/api/v1/users/availability/bulk', {})).status).toBe(400);
    expect((await call('POST', '/api/v1/users/availability/bulk', { usernames: ['no spaces'] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/availability/bulk', { emails: ['not-an-email'] })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/availability/bulk', { usernames: ['ann'], extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/users/availability/bulk', { usernames: ['ann'] }, false)).status).toBe(401);
  });

  it('shows role changes for one person, newest first', async () => {
    const empty = await json(await call('GET', `/api/v1/users/${annId}/role-history`));
    expect(empty.data).toMatchObject({ userId: annId, currentRoleId: 'author', items: [] });
    expect((await call('PATCH', `/api/v1/users/${annId}`, { roleId: 'editor' })).status).toBe(200);
    expect((await call('PATCH', `/api/v1/users/${annId}`, { roleId: 'contributor' })).status).toBe(200);
    const body = await json(await call('GET', `/api/v1/users/${annId}/role-history`));
    expect(body.data.currentRoleId).toBe('contributor');
    expect(body.data.items).toHaveLength(2);
    expect(body.data.items[0]).toMatchObject({ from: 'editor', to: 'contributor', actorName: expect.any(String) });
    expect(body.data.items[1]).toMatchObject({ from: 'author', to: 'editor' });
    const one = await json(await call('GET', `/api/v1/users/${annId}/role-history?limit=1`));
    expect(one.data.items).toHaveLength(1);
    expect((await call('GET', `/api/v1/users/${annId}/role-history?limit=0`)).status).toBe(400);
    expect((await call('GET', '/api/v1/users/missing/role-history')).status).toBe(404);
    expect((await call('GET', `/api/v1/users/${annId}/role-history`, undefined, false)).status).toBe(401);
  });
});
