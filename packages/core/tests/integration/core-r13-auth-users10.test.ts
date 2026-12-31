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

describe('core r13 auth/users10', () => {
  let siteDir: string; let server: Server; let baseUrl: string; let cookie = ''; let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const req = async (method: string, path: string, body?: unknown, ck = cookie, extra: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: ck, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const basic = (user: string, token: string) => ({ Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}` });
  const sql = (text: string, ...args: unknown[]) => {
    const db = new Database(join(siteDir, 'data', 'mayo.db'));
    db.prepare(text).run(...(args as never[]));
    db.close();
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r13-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await req('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' }, '');
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'admin', password: 'Password123' }) });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    await login.json(); adminId = (await req('GET', '/api/v1/auth/me')).json.data.user.id;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('user stats count status, role and two-factor coverage', async () => {
    await req('POST', '/api/v1/users', { username: 'statty', email: 'statty@u.test', displayName: 'Statty', password: 'Password123', roleId: 'author', status: 'suspended' });
    const r = await req('GET', '/api/v1/users/stats');
    expect(r.status).toBe(200);
    expect(r.json.data.total).toBeGreaterThanOrEqual(2);
    expect(r.json.data.byStatus).toMatchObject({ active: expect.any(Number), suspended: 1, pending: expect.any(Number) });
    expect(r.json.data.byRole['super-admin']).toBe(1);
    expect(r.json.data.byRole.author).toBeGreaterThanOrEqual(1);
    expect(r.json.data.twoFactor).toMatchObject({ enabled: 0, activeUsers: r.json.data.byStatus.active });
    expect(JSON.stringify(r.json)).not.toContain('passwordHash');
    expect((await req('GET', '/api/v1/users/stats', undefined, '')).status).toBe(401);
  });

  it('username/email availability is case-insensitive and validates input', async () => {
    const taken = await req('GET', '/api/v1/users/check?username=ADMIN&email=A@U.TEST');
    expect(taken.status).toBe(200);
    expect(taken.json.data).toMatchObject({ username: { value: 'ADMIN', available: false }, email: { available: false } });
    const free = await req('GET', '/api/v1/users/check?username=brand-new-name&email=new@u.test');
    expect(free.json.data.username.available).toBe(true);
    expect(free.json.data.email.available).toBe(true);
    const bad = await req('GET', '/api/v1/users/check?username=no%20spaces!&email=not-an-email');
    expect(bad.json.data.username).toMatchObject({ available: false, reason: 'invalid' });
    expect(bad.json.data.email).toMatchObject({ available: false, reason: 'invalid' });
    expect((await req('GET', '/api/v1/users/check')).status).toBe(400);
    expect((await req('GET', '/api/v1/users/check?username=free-name', undefined, '')).status).toBe(401);
  });

  it('dormant accounts: active, old, no recent sign-in; junk days 400', async () => {
    const made = await req('POST', '/api/v1/users', { username: 'sleepy', email: 'sleepy@u.test', displayName: 'Sleepy', password: 'Password123', roleId: 'author' });
    const id = made.json.data.user.id;
    sql("UPDATE users SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", id);
    const r = await req('GET', '/api/v1/users/dormant?days=90&perPage=200');
    expect(r.status).toBe(200);
    const row = r.json.data.items.find((x: any) => x.id === id);
    expect(row).toMatchObject({ username: 'sleepy', lastLoginAt: null });
    expect(r.json.data.items.map((x: any) => x.id)).not.toContain(adminId);
    expect(r.json.data).toMatchObject({ days: 90, total: r.json.data.items.length });
    expect(JSON.stringify(r.json)).not.toContain('passwordHash');
    expect((await req('GET', '/api/v1/users/dormant?days=1')).status).toBe(400);
    expect((await req('GET', '/api/v1/users/dormant?days=abc')).status).toBe(400);
  });

  it('role permission preview shows added/removed/affected without writing', async () => {
    const roles = await req('GET', '/api/v1/users/roles');
    const author = roles.json.data.items.find((x: any) => x.id === 'author');
    const next = [...author.permissions, 'users:manage'].filter((p: string) => p !== author.permissions[0]);
    const r = await req('POST', '/api/v1/users/roles/author/permission-preview', { permissions: next });
    expect(r.status).toBe(200);
    expect(r.json.data.added).toContain('users:manage');
    expect(r.json.data.removed).toContain(author.permissions[0]);
    expect(r.json.data.affectedUsers).toBeGreaterThanOrEqual(1);
    const after = await req('GET', '/api/v1/users/roles');
    expect(after.json.data.items.find((x: any) => x.id === 'author').permissions).toEqual(author.permissions);
    expect((await req('POST', '/api/v1/users/roles/author/permission-preview', { permissions: ['nope:nope'] })).status).toBe(400);
    expect((await req('POST', '/api/v1/users/roles/missing/permission-preview', { permissions: [] })).status).toBe(404);
    expect((await req('POST', '/api/v1/users/roles/super-admin/permission-preview', { permissions: [] })).status).toBe(403);
  });

  it('extending an application password expiry needs the current password and a live expiry', async () => {
    const created = await req('POST', '/api/v1/auth/app-passwords', { name: 'extendme', password: 'Password123', expiresInDays: 10 });
    expect(created.status).toBe(201);
    const { id, token, expiresAt } = created.json.data;
    expect((await req('POST', `/api/v1/auth/app-passwords/${id}/extend`, { password: 'WrongPass123', days: 30 })).status).toBe(403);
    expect((await req('POST', `/api/v1/auth/app-passwords/${id}/extend`, { password: 'Password123', days: 30 }, '', basic('admin', token))).status).toBe(403);
    const r = await req('POST', `/api/v1/auth/app-passwords/${id}/extend`, { password: 'Password123', days: 30 });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(Date.parse(r.json.data.expiresAt) - Date.parse(expiresAt)).toBe(30 * 24 * 60 * 60 * 1000);
    expect((await req('POST', `/api/v1/auth/app-passwords/${id}/extend`, { password: 'Password123', days: 0 })).status).toBe(400);
    expect((await req('POST', '/api/v1/auth/app-passwords/missing/extend', { password: 'Password123', days: 30 })).status).toBe(404);
    const forever = await req('POST', '/api/v1/auth/app-passwords', { name: 'forever', password: 'Password123' });
    expect((await req('POST', `/api/v1/auth/app-passwords/${forever.json.data.id}/extend`, { password: 'Password123', days: 30 })).status).toBe(409);
    sql("UPDATE application_passwords SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", id);
    expect((await req('POST', `/api/v1/auth/app-passwords/${id}/extend`, { password: 'Password123', days: 30 })).status).toBe(409);
  });
});
