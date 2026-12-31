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

describe('core r15 auth/users12', () => {
  let siteDir: string; let server: Server; let baseUrl: string; let cookie = ''; let adminId = '';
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
  const makeUser = async (username: string, roleId = 'author') =>
    (await req('POST', '/api/v1/users', { username, email: `${username}@u.test`, displayName: username, password: 'Password123', roleId })).json.data.user.id as string;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r15-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await req('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' }, '');
    cookie = (await loginAs('admin')).cookie;
    adminId = (await req('GET', '/api/v1/auth/me')).json.data.user.id;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('lists active accounts without two-factor, filterable by role, paged', async () => {
    const plain = await makeUser('plain15');
    const guarded = await makeUser('guarded15');
    await sql("INSERT INTO user_totp (user_id, secret, enabled, last_used_step, recovery_codes, created_at) VALUES (?, 's', ?, 0, '[]', '2026-01-01T00:00:00.000Z')", guarded, onSqlite ? 1 : true);
    const suspended = await makeUser('sleepy15', 'subscriber');
    await req('PATCH', `/api/v1/users/${suspended}`, { status: 'suspended' });
    const r = await req('GET', '/api/v1/users/without-two-factor');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    const ids = r.json.data.items.map((x: any) => x.id);
    expect(ids).toContain(plain);
    expect(ids).toContain(adminId);
    expect(ids).not.toContain(guarded);
    expect(ids).not.toContain(suspended);
    expect(r.json.data.total).toBe(ids.length);
    expect(JSON.stringify(r.json)).not.toContain('passwordHash');
    const authors = await req('GET', '/api/v1/users/without-two-factor?role=author');
    expect(authors.json.data.items.every((x: any) => x.roleId === 'author')).toBe(true);
    expect(authors.json.data.items.map((x: any) => x.id)).toContain(plain);
    expect((await req('GET', '/api/v1/users/without-two-factor?role=nope')).status).toBe(400);
    const page = await req('GET', '/api/v1/users/without-two-factor?perPage=1&page=1');
    expect(page.json.data.items).toHaveLength(1);
    expect(page.json.data.total).toBeGreaterThan(1);
    const plainCookie = (await loginAs('plain15')).cookie;
    expect((await req('GET', '/api/v1/users/without-two-factor', undefined, plainCookie)).status).toBe(403);
  });

  it('admin reads one person sign-in history with result filter', async () => {
    const id = await makeUser('hist15');
    await loginAs('hist15');
    await loginAs('hist15@u.test', 'WrongPass123');
    await loginAs('hist15', 'WrongPass123');
    const r = await req('GET', `/api/v1/users/${id}/login-history`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.json.data.items.filter((x: any) => x.ok)).toHaveLength(1);
    expect(r.json.data.items.filter((x: any) => !x.ok).length).toBeGreaterThanOrEqual(1);
    const failed = await req('GET', `/api/v1/users/${id}/login-history?result=failed&limit=5`);
    expect(failed.json.data.items.every((x: any) => !x.ok)).toBe(true);
    const good = await req('GET', `/api/v1/users/${id}/login-history?result=success`);
    expect(good.json.data.items.every((x: any) => x.ok)).toBe(true);
    expect((await req('GET', `/api/v1/users/${id}/login-history?result=junk`)).status).toBe(400);
    expect((await req('GET', `/api/v1/users/${id}/login-history?limit=0`)).status).toBe(400);
    expect((await req('GET', '/api/v1/users/missing/login-history')).status).toBe(404);
    const own = (await loginAs('hist15')).cookie;
    expect((await req('GET', `/api/v1/users/${id}/login-history`, undefined, own)).status).toBe(403);
  });

  it('admin lists one person credentials safely, no secrets', async () => {
    const id = await makeUser('creds15');
    const own = (await loginAs('creds15')).cookie;
    const made = await req('POST', '/api/v1/auth/app-passwords', { name: 'phone15', password: 'Password123', expiresInDays: 5 }, own);
    expect(made.status).toBe(201);
    await sql("INSERT INTO passkeys (id, user_id, name, credential_id, public_key_spki, algorithm, counter, created_at) VALUES ('pk-r15', ?, 'Key15', 'cred-secret-15', 'pub', -7, 9, '2026-01-01T00:00:00.000Z')", id);
    const r = await req('GET', `/api/v1/users/${id}/credentials`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.json.data.twoFactorEnabled).toBe(false);
    expect(r.json.data.applicationPasswords).toHaveLength(1);
    expect(r.json.data.applicationPasswords[0]).toMatchObject({ name: 'phone15', state: 'live' });
    expect(r.json.data.passkeys).toEqual([expect.objectContaining({ id: 'pk-r15', name: 'Key15' })]);
    const text = JSON.stringify(r.json);
    expect(text).not.toContain(made.json.data.token);
    expect(text).not.toContain('cred-secret-15');
    expect(text).not.toContain('counter');
    expect(text).not.toContain('tokenHash');
    expect((await req('GET', '/api/v1/users/missing/credentials')).status).toBe(404);
    expect((await req('GET', `/api/v1/users/${id}/credentials`, undefined, own)).status).toBe(403);
  });

  it('permission check explains allowed, denied and super-admin', async () => {
    const author = await makeUser('check15');
    const yes = await req('POST', `/api/v1/users/${author}/permission-check`, { permission: 'posts:create' });
    expect(yes.status).toBe(200);
    expect(yes.json.data).toMatchObject({ permission: 'posts:create', allowed: true, via: 'role', roleId: 'author' });
    const no = await req('POST', `/api/v1/users/${author}/permission-check`, { permission: 'users:manage' });
    expect(no.json.data).toMatchObject({ allowed: false, via: 'none' });
    const sup = await req('POST', `/api/v1/users/${adminId}/permission-check`, { permission: 'users:manage' });
    expect(sup.json.data).toMatchObject({ allowed: true, via: 'super-admin' });
    expect((await req('POST', `/api/v1/users/${author}/permission-check`, { permission: 'nope:nope' })).status).toBe(400);
    expect((await req('POST', `/api/v1/users/${author}/permission-check`, {})).status).toBe(400);
    expect((await req('POST', '/api/v1/users/missing/permission-check', { permission: 'posts:create' })).status).toBe(404);
  });

  it('own security events list credential changes, newest first, safe fields', async () => {
    const made = await req('POST', '/api/v1/auth/app-passwords', { name: 'events15', password: 'Password123' });
    expect(made.status).toBe(201);
    await req('DELETE', `/api/v1/auth/app-passwords/${made.json.data.id}`);
    const r = await req('GET', '/api/v1/auth/security-events?limit=10');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    const actions = r.json.data.items.map((x: any) => x.action);
    expect(actions).toContain('app_password.created');
    expect(actions).toContain('app_password.revoked');
    expect(actions).toContain('auth.login');
    expect(actions.indexOf('app_password.revoked')).toBeLessThan(actions.indexOf('app_password.created'));
    expect(JSON.stringify(r.json)).not.toContain(made.json.data.token);
    expect((await req('GET', '/api/v1/auth/security-events?limit=0')).status).toBe(400);
    expect((await req('GET', '/api/v1/auth/security-events', undefined, '')).status).toBe(401);
  });
});
