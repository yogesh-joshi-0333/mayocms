import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { onSqlite, rawQuery } from '../helpers/dialect.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('core r16 auth/users13', () => {
  let siteDir: string; let server: Server; let baseUrl: string; let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const req = async (method: string, path: string, body?: unknown, ck = cookie) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: ck }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const loginAs = async (email: string, password = 'Password123') => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email, password }) });
    await res.json();
    return { status: res.status, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
  };
  // rawQuery, not the SQLite file: this suite also runs on PostgreSQL/MySQL.
  const sql = (text: string, ...args: unknown[]) => rawQuery(text, args);

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r16-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await req('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' }, '');
    cookie = (await loginAs('admin')).cookie;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('role names are unique ignoring case and extra spaces, on create and rename', async () => {
    const made = await req('POST', '/api/v1/users/roles', { id: 'helpers16', name: 'Helpers 16', permissions: [] });
    expect(made.status).toBe(201);
    const dup = await req('POST', '/api/v1/users/roles', { id: 'helpers16b', name: '  helpers   16 ', permissions: [] });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe('ROLE_NAME_EXISTS');
    const builtIn = await req('POST', '/api/v1/users/roles', { id: 'editors16', name: 'Editor', permissions: [] });
    expect(builtIn.status).toBe(409);
    const other = await req('POST', '/api/v1/users/roles', { id: 'others16', name: 'Others 16', permissions: [] });
    expect(other.status).toBe(201);
    const rename = await req('PATCH', '/api/v1/users/roles/others16', { name: 'HELPERS 16' });
    expect(rename.status).toBe(409);
    expect(rename.json.error.code).toBe('ROLE_NAME_EXISTS');
    // Renaming a role to its own name (different case) stays allowed.
    const own = await req('PATCH', '/api/v1/users/roles/helpers16', { name: 'helpers 16' });
    expect(own.status).toBe(200);
  });

  it('compares two roles permission by permission', async () => {
    expect((await req('POST', '/api/v1/users/roles', { id: 'cmp-a16', name: 'Compare A16', permissions: ['posts:create', 'posts:update'] })).status).toBe(201);
    expect((await req('POST', '/api/v1/users/roles', { id: 'cmp-b16', name: 'Compare B16', permissions: ['posts:update', 'media:upload'] })).status).toBe(201);
    const r = await req('GET', '/api/v1/users/roles/compare?from=cmp-a16&to=cmp-b16');
    expect(r.status).toBe(200);
    expect(r.json.data.from).toMatchObject({ id: 'cmp-a16', userCount: 0 });
    expect(r.json.data.to).toMatchObject({ id: 'cmp-b16', userCount: 0 });
    expect(r.json.data.onlyFrom).toEqual(['posts:create']);
    expect(r.json.data.onlyTo).toEqual(['media:upload']);
    expect(r.json.data.common).toEqual(['posts:update']);
    const same = await req('GET', '/api/v1/users/roles/compare?from=cmp-a16&to=cmp-a16');
    expect(same.status).toBe(200);
    expect(same.json.data.onlyFrom).toEqual([]);
    expect((await req('GET', '/api/v1/users/roles/compare?from=cmp-a16')).status).toBe(400);
    expect((await req('GET', '/api/v1/users/roles/compare?from=nope16&to=cmp-b16')).status).toBe(404);
    const plain = await req('POST', '/api/v1/users', { username: 'plain16', email: 'plain16@u.test', displayName: 'Plain', password: 'Password123', roleId: 'author' });
    expect(plain.status).toBe(201);
    const plainCookie = (await loginAs('plain16')).cookie;
    expect((await req('GET', '/api/v1/users/roles/compare?from=cmp-a16&to=cmp-b16', undefined, plainCookie)).status).toBe(403);
  });

  it('unknown fields in user and role writes answer 400 instead of being ignored', async () => {
    const typoRole = await req('POST', '/api/v1/users/roles', { id: 'typo16', name: 'Typo 16', permissons: [] });
    expect(typoRole.status).toBe(400);
    const typoUser = await req('POST', '/api/v1/users', { username: 'typo16', email: 'typo16@u.test', displayName: 'Typo', password: 'Password123', role: 'author' });
    expect(typoUser.status).toBe(400);
    const typoInvite = await req('POST', '/api/v1/users/invite', { email: 'inv16@u.test', roleId: 'author', sendEmail: true });
    expect(typoInvite.status).toBe(400);
    const list = await req('GET', '/api/v1/users?search=plain16');
    const id = list.json.data.items[0].id;
    const typoPatch = await req('PATCH', `/api/v1/users/${id}`, { displayname: 'Nope' });
    expect(typoPatch.status).toBe(400);
    const typoRolePatch = await req('PATCH', '/api/v1/users/roles/cmp-a16', { permission: [] });
    expect(typoRolePatch.status).toBe(400);
    // Known fields still work.
    expect((await req('PATCH', `/api/v1/users/${id}`, { displayName: 'Plain Sixteen' })).status).toBe(200);
  });

  it('two-factor status reports a pending setup and low recovery codes', async () => {
    const before = await req('GET', '/api/v1/auth/totp');
    expect(before.json.data).toMatchObject({ enabled: false, pendingSetup: false, recoveryCodesLow: false });
    const setup = await req('POST', '/api/v1/auth/totp/setup', { password: 'Password123' });
    expect(setup.status).toBe(200);
    const pending = await req('GET', '/api/v1/auth/totp');
    expect(pending.json.data).toMatchObject({ enabled: false, pendingSetup: true, recoveryCodesLow: false });
    const adminId = (await req('GET', '/api/v1/auth/me')).json.data.user.id;
    await sql("UPDATE user_totp SET enabled = ?, recovery_codes = '[\"a\",\"b\"]' WHERE user_id = ?", onSqlite ? 1 : true, adminId);
    const low = await req('GET', '/api/v1/auth/totp');
    expect(low.json.data).toMatchObject({ enabled: true, pendingSetup: false, recoveryCodesRemaining: 2, recoveryCodesLow: true });
    await sql("UPDATE user_totp SET recovery_codes = '[\"a\",\"b\",\"c\",\"d\",\"e\"]' WHERE user_id = ?", adminId);
    const fine = await req('GET', '/api/v1/auth/totp');
    expect(fine.json.data.recoveryCodesLow).toBe(false);
    await sql('DELETE FROM user_totp WHERE user_id = ?', adminId);
  });

  it('role list can be searched by id, name or description', async () => {
    const byName = await req('GET', '/api/v1/users/roles?search=compare%20a16');
    expect(byName.status).toBe(200);
    expect(byName.json.data.items.map((x: any) => x.id)).toEqual(['cmp-a16']);
    expect(byName.json.data.availablePermissions.length).toBeGreaterThan(0);
    const byId = await req('GET', '/api/v1/users/roles?search=HELPERS16');
    expect(byId.json.data.items.map((x: any) => x.id)).toEqual(['helpers16']);
    const none = await req('GET', '/api/v1/users/roles?search=zzzz16');
    expect(none.json.data.items).toEqual([]);
    const all = await req('GET', '/api/v1/users/roles');
    expect(all.json.data.items.length).toBeGreaterThan(6);
    expect((await req('GET', `/api/v1/users/roles?search=${'x'.repeat(101)}`)).status).toBe(400);
  });
});
