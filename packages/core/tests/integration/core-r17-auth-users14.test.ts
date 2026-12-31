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

describe('auth/users round 17', () => {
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r17-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R17', adminUsername: 'owner1', adminEmail: 'o@r17.test', adminPassword: 'Password123' }, false);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    for (const username of ['ann', 'bob']) {
      const res = await call('POST', '/api/v1/users', { username, email: `${username}@r17.test`, displayName: username, password: 'Password123', roleId: 'author' });
      expect(res.status).toBe(201);
      if (username === 'ann') annId = (await json(res)).data.user.id;
    }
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

  it('renames a username, refusing clashes in any case and reserved names', async () => {
    const clash = await call('PATCH', `/api/v1/users/${annId}`, { username: 'BOB' });
    expect(clash.status).toBe(409);
    expect((await json(clash)).error.code).toBe('USER_ALREADY_EXISTS');
    const reserved = await call('PATCH', `/api/v1/users/${annId}`, { username: 'Admin' });
    expect(reserved.status).toBe(400);
    expect((await json(reserved)).error.code).toBe('RESERVED_USERNAME');
    const bad = await call('PATCH', `/api/v1/users/${annId}`, { username: 'no spaces!' });
    expect(bad.status).toBe(400);
    const okRes = await call('PATCH', `/api/v1/users/${annId}`, { username: 'Annie' });
    expect(okRes.status).toBe(200);
    expect((await json(okRes)).data.user.username).toBe('Annie');
    // Same name in another case is a rename of itself, not a clash.
    const recase = await call('PATCH', `/api/v1/users/${annId}`, { username: 'annie' });
    expect(recase.status).toBe(200);
  });

  it('adds and removes role permissions without replacing the whole set', async () => {
    const created = await call('POST', '/api/v1/users/roles', { name: 'R17 Role', permissions: ['posts:read'] });
    expect(created.status).toBe(201);
    const roleId = (await json(created)).data.id as string;
    const res = await call('POST', `/api/v1/users/roles/${roleId}/permissions`, { add: ['media:read', 'posts:read'] });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.data.added).toEqual(['media:read']);
    expect(body.data.permissions).toEqual(['media:read', 'posts:read']);
    const removed = await call('POST', `/api/v1/users/roles/${roleId}/permissions`, { remove: ['posts:read', 'posts:create'] });
    expect((await json(removed)).data.removed).toEqual(['posts:read']);
    expect((await call('POST', `/api/v1/users/roles/${roleId}/permissions`, { add: ['nope:nope'] })).status).toBe(400);
    expect((await call('POST', `/api/v1/users/roles/${roleId}/permissions`, { add: ['media:read'], remove: ['media:read'] })).status).toBe(400);
    expect((await call('POST', `/api/v1/users/roles/${roleId}/permissions`, {})).status).toBe(400);
    expect((await call('POST', '/api/v1/users/roles/super-admin/permissions', { add: ['posts:read'] })).status).toBe(403);
    expect((await call('POST', '/api/v1/users/roles/missing-role/permissions', { add: ['posts:read'] })).status).toBe(404);
  });

  it('filters the user list by creation date', async () => {
    const future = await json(await call('GET', '/api/v1/users?createdAfter=2999-01-01'));
    expect(future.data.total).toBe(0);
    const past = await json(await call('GET', '/api/v1/users?createdBefore=2999-01-01'));
    expect(past.data.total).toBe(3);
    expect((await call('GET', '/api/v1/users?createdAfter=not-a-date')).status).toBe(400);
    expect((await call('GET', '/api/v1/users?createdAfter=2999-01-02&createdBefore=2999-01-01')).status).toBe(400);
  });

  it('refuses unknown fields on own-account writes instead of ignoring them', async () => {
    expect((await call('PATCH', '/api/v1/auth/profile', { displayName: 'Owner', roleId: 'subscriber' })).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/email', { email: 'new@r17.test', roleId: 'admin', password: 'Password123' })).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/app-passwords', { name: 'x', password: 'Password123', roleId: 'admin' })).status).toBe(400);
    const okRes = await call('PATCH', '/api/v1/auth/profile', { displayName: 'Owner One' });
    expect(okRes.status).toBe(200);
  });

  it('publishes the password rules clients must meet', async () => {
    const res = await call('GET', '/api/v1/auth/password-policy', undefined, false);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.data).toMatchObject({ minLength: 8, maxLength: 100, requiresLowercase: true, requiresUppercase: true, requiresNumber: true });
  });
});
