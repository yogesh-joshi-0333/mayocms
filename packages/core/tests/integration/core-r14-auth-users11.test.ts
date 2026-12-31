import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import Database from 'better-sqlite3';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('core r14 auth/users11', () => {
  let siteDir: string; let server: Server; let baseUrl: string; let cookie = ''; let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const req = async (method: string, path: string, body?: unknown, ck = cookie, extra: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: ck, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const loginAs = async (email: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email, password: 'Password123' }) });
    await res.json();
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const basic = (user: string, token: string) => ({ Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}` });
  const sql = (text: string, ...args: unknown[]) => {
    const db = new Database(join(siteDir, 'data', 'mayo.db'));
    db.prepare(text).run(...(args as never[]));
    db.close();
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r14-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await req('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' }, '');
    cookie = await loginAs('admin');
    adminId = (await req('GET', '/api/v1/auth/me')).json.data.user.id;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('admin lists and revokes one session of another user, never the own current one', async () => {
    const made = await req('POST', '/api/v1/users', { username: 'sessy', email: 'sessy@u.test', displayName: 'Sessy', password: 'Password123', roleId: 'author' });
    const id = made.json.data.user.id;
    const sessyCookie = await loginAs('sessy');
    const list = await req('GET', `/api/v1/users/${id}/sessions`);
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toContain('no-store');
    expect(list.json.data.items).toHaveLength(1);
    expect(list.json.data.items[0]).toMatchObject({ current: false });
    expect(JSON.stringify(list.json)).not.toContain('passwordHash');
    const sid = list.json.data.items[0].id;
    expect((await req('GET', `/api/v1/users/${id}/sessions`, undefined, sessyCookie)).status).toBe(403);
    expect((await req('GET', '/api/v1/users/missing/sessions')).status).toBe(404);
    // Own current session cannot be revoked through the admin route.
    const own = await req('GET', `/api/v1/users/${adminId}/sessions`);
    const current = own.json.data.items.find((x: any) => x.current);
    expect(current).toBeTruthy();
    expect((await req('DELETE', `/api/v1/users/${adminId}/sessions/${current.id}`)).status).toBe(409);
    expect((await req('DELETE', `/api/v1/users/${id}/sessions/nope`)).status).toBe(404);
    const gone = await req('DELETE', `/api/v1/users/${id}/sessions/${sid}`);
    expect(gone.status).toBe(200);
    expect(gone.json.data).toMatchObject({ revoked: true, userId: id });
    expect((await req('GET', '/api/v1/auth/me', undefined, sessyCookie)).status).toBe(401);
    expect((await req('GET', `/api/v1/users/${id}/sessions`)).json.data.items).toHaveLength(0);
  });

  it('app-password list filters by state and reports derived state', async () => {
    const live = await req('POST', '/api/v1/auth/app-passwords', { name: 'r14-live', password: 'Password123', expiresInDays: 10 });
    const old = await req('POST', '/api/v1/auth/app-passwords', { name: 'r14-old', password: 'Password123', expiresInDays: 10 });
    const forever = await req('POST', '/api/v1/auth/app-passwords', { name: 'r14-forever', password: 'Password123' });
    sql("UPDATE application_passwords SET expires_at = '2000-01-01T00:00:00.000Z', last_used_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", old.json.data.id);
    const all = await req('GET', '/api/v1/auth/app-passwords');
    const byName = Object.fromEntries(all.json.data.map((x: any) => [x.name, x]));
    expect(byName['r14-live']).toMatchObject({ state: 'live' });
    expect(byName['r14-old']).toMatchObject({ state: 'expired' });
    expect(byName['r14-forever']).toMatchObject({ state: 'live', expiresAt: null });
    const names = async (q: string) => (await req('GET', `/api/v1/auth/app-passwords?${q}`)).json.data.map((x: any) => x.name);
    expect(await names('state=expired')).toContain('r14-old');
    expect(await names('state=expired')).not.toContain('r14-live');
    expect(await names('state=never-used')).toContain('r14-live');
    expect(await names('state=never-used')).not.toContain('r14-old');
    expect(await names('state=expiring&withinDays=30')).toContain('r14-live');
    expect(await names('state=expiring&withinDays=30')).not.toContain('r14-forever');
    expect(await names('state=expiring&withinDays=5')).not.toContain('r14-live');
    expect((await req('GET', '/api/v1/auth/app-passwords?state=junk')).status).toBe(400);
    expect((await req('GET', '/api/v1/auth/app-passwords?state=expiring&withinDays=0')).status).toBe(400);
    expect(live.status + forever.status).toBe(402);
  });

  it('own credential single reads are safe and hide other people\'s', async () => {
    const created = await req('POST', '/api/v1/auth/app-passwords', { name: 'r14-single', password: 'Password123', expiresInDays: 90 });
    const one = await req('GET', `/api/v1/auth/app-passwords/${created.json.data.id}`);
    expect(one.status).toBe(200);
    expect(one.headers.get('cache-control')).toContain('no-store');
    expect(one.json.data).toMatchObject({ id: created.json.data.id, name: 'r14-single', state: 'live' });
    expect(JSON.stringify(one.json)).not.toContain(created.json.data.token);
    expect((await req('GET', '/api/v1/auth/app-passwords/missing')).status).toBe(404);
    sql("INSERT INTO passkeys (id, user_id, name, credential_id, public_key_spki, algorithm, counter, created_at) VALUES ('pk-r14', ?, 'My key', 'cred-secret-id', 'pub', -7, 3, '2026-01-01T00:00:00.000Z')", adminId);
    const pk = await req('GET', '/api/v1/auth/passkeys/pk-r14');
    expect(pk.status).toBe(200);
    expect(pk.json.data).toMatchObject({ id: 'pk-r14', name: 'My key' });
    expect(JSON.stringify(pk.json)).not.toContain('cred-secret-id');
    expect(JSON.stringify(pk.json)).not.toContain('counter');
    expect((await req('GET', '/api/v1/auth/passkeys/missing')).status).toBe(404);
  });

  it('permission catalogue groups by area with role and user counts, searchable', async () => {
    const r = await req('GET', '/api/v1/users/permissions');
    expect(r.status).toBe(200);
    expect(r.json.data.total).toBeGreaterThan(0);
    const flat = r.json.data.groups.flatMap((g: any) => g.permissions);
    expect(flat).toHaveLength(r.json.data.total);
    const usersManage = flat.find((p: any) => p.id === 'users:manage');
    expect(usersManage).toMatchObject({ area: 'users' });
    expect(usersManage.roleCount).toBeGreaterThanOrEqual(1);
    expect(usersManage.userCount).toBeGreaterThanOrEqual(1);
    const group = r.json.data.groups.find((g: any) => g.area === 'users');
    expect(group.permissions.map((p: any) => p.id)).toContain('users:manage');
    const found = await req('GET', '/api/v1/users/permissions?search=users%3Amanage');
    expect(found.json.data.total).toBe(1);
    expect((await req('GET', '/api/v1/users/permissions', undefined, '')).status).toBe(401);
  });

  it('sign out everywhere ends every session including this one, password required', async () => {
    const made = await req('POST', '/api/v1/users', { username: 'everywhere', email: 'everywhere@u.test', displayName: 'Ev', password: 'Password123', roleId: 'author' });
    expect(made.status).toBe(201);
    const c1 = await loginAs('everywhere');
    const c2 = await loginAs('everywhere');
    expect((await req('POST', '/api/v1/auth/logout-all', { password: 'WrongPass123' }, c1)).status).toBe(403);
    const appPw = await req('POST', '/api/v1/auth/app-passwords', { name: 'r14-logout', password: 'Password123' }, c1);
    expect((await req('POST', '/api/v1/auth/logout-all', { password: 'Password123' }, '', basic('everywhere', appPw.json.data.token))).status).toBe(403);
    const r = await req('POST', '/api/v1/auth/logout-all', { password: 'Password123' }, c1);
    expect(r.status).toBe(200);
    expect(r.json.data.revokedCount).toBeGreaterThanOrEqual(2);
    expect(r.headers.get('set-cookie') ?? '').toContain('Expires=Thu, 01 Jan 1970');
    expect((await req('GET', '/api/v1/auth/me', undefined, c1)).status).toBe(401);
    expect((await req('GET', '/api/v1/auth/me', undefined, c2)).status).toBe(401);
  });
});
