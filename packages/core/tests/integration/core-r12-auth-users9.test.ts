import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { rawQuery } from '../helpers/dialect.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('core r12 auth/users9', () => {
  let siteDir: string; let server: Server; let baseUrl: string; let cookie = ''; let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const req = async (method: string, path: string, body?: unknown, ck = cookie, extra: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: ck, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const basic = (user: string, token: string) => ({ Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}` });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r12-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await req('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' }, '');
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'admin', password: 'Password123' }) });
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    await login.json(); adminId = (await req('GET', '/api/v1/auth/me')).json.data.user.id;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('rotating an application password kills the old token, keeps name and expiry', async () => {
    const created = await req('POST', '/api/v1/auth/app-passwords', { name: 'sync', password: 'Password123', expiresInDays: 30 });
    expect(created.status).toBe(201);
    const { id, token: oldToken, expiresAt } = created.json.data;
    expect((await req('GET', '/api/v1/auth/me', undefined, '', basic('admin', oldToken))).status).toBe(200);
    // Wrong current password and an app password itself cannot rotate.
    expect((await req('POST', `/api/v1/auth/app-passwords/${id}/rotate`, { password: 'WrongPass123' })).status).toBe(403);
    expect((await req('POST', `/api/v1/auth/app-passwords/${id}/rotate`, { password: 'Password123' }, '', basic('admin', oldToken))).status).toBe(403);
    const rotated = await req('POST', `/api/v1/auth/app-passwords/${id}/rotate`, { password: 'Password123' });
    expect(rotated.status).toBe(200);
    expect(rotated.headers.get('cache-control')).toContain('no-store');
    expect(rotated.json.data).toMatchObject({ id, name: 'sync', expiresAt, rotated: true });
    expect(rotated.json.data.token).not.toBe(oldToken);
    expect((await req('GET', '/api/v1/auth/me', undefined, '', basic('admin', oldToken))).status).toBe(401);
    expect((await req('GET', '/api/v1/auth/me', undefined, '', basic('admin', rotated.json.data.token))).status).toBe(200);
    expect((await req('POST', '/api/v1/auth/app-passwords/missing/rotate', { password: 'Password123' })).status).toBe(404);
    // rawQuery, not the SQLite file: this suite also runs on PostgreSQL/MySQL.
    await rawQuery("UPDATE application_passwords SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", [id]);
    expect((await req('POST', `/api/v1/auth/app-passwords/${id}/rotate`, { password: 'Password123' })).status).toBe(409);
  });

  it('who holds a permission: paged, super-admin included, unknown permission 404', async () => {
    const made = await req('POST', '/api/v1/users', { username: 'holder', email: 'holder@u.test', displayName: 'Holder', password: 'Password123', roleId: 'admin' });
    expect(made.status).toBe(201);
    const r = await req('GET', '/api/v1/users/permissions/users%3Amanage/users?perPage=1');
    expect(r.status).toBe(200);
    expect(r.json.data.items).toHaveLength(1);
    expect(r.json.data.total).toBeGreaterThanOrEqual(2);
    expect(r.json.data.permission).toBe('users:manage');
    expect(Array.isArray(r.json.data.roles)).toBe(true);
    const all = await req('GET', '/api/v1/users/permissions/users%3Amanage/users?perPage=200');
    const ids = all.json.data.items.map((x: any) => x.id);
    expect(ids).toContain(adminId);
    expect(ids).toContain(made.json.data.user.id);
    expect(JSON.stringify(all.json)).not.toContain('passwordHash');
    expect((await req('GET', '/api/v1/users/permissions/nope%3Anope/users')).status).toBe(404);
    expect((await req('GET', '/api/v1/users/permissions/users%3Amanage/users', undefined, '')).status).toBe(401);
  });

  it('own personal data export is signed-in only and carries no secrets', async () => {
    const r = await req('GET', '/api/v1/auth/export');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.headers.get('content-disposition')).toContain('personal-data.json');
    expect(r.json.data.user).toMatchObject({ id: adminId, email: 'a@u.test' });
    expect(JSON.stringify(r.json)).not.toContain('passwordHash');
    expect(JSON.stringify(r.json)).not.toContain('tokenHash');
    const created = await req('POST', '/api/v1/auth/app-passwords', { name: 'exporter', password: 'Password123' });
    expect((await req('GET', '/api/v1/auth/export', undefined, '', basic('admin', created.json.data.token))).status).toBe(403);
    expect((await req('GET', '/api/v1/auth/export', undefined, '')).status).toBe(401);
  });

  it('sign-in history honours limit and result filter, junk answers 400', async () => {
    await req('POST', '/api/v1/auth/login', { email: 'admin', password: 'WrongPass123' }, '');
    const failed = await req('GET', '/api/v1/auth/login-history?result=failed&limit=5');
    expect(failed.status).toBe(200);
    expect(failed.json.data.length).toBeGreaterThanOrEqual(1);
    expect(failed.json.data.every((x: any) => x.ok === false)).toBe(true);
    const good = await req('GET', '/api/v1/auth/login-history?result=success&limit=1');
    expect(good.json.data).toHaveLength(1);
    expect(good.json.data[0].ok).toBe(true);
    expect((await req('GET', '/api/v1/auth/login-history?limit=0')).status).toBe(400);
    expect((await req('GET', '/api/v1/auth/login-history?limit=101')).status).toBe(400);
    expect((await req('GET', '/api/v1/auth/login-history?result=maybe')).status).toBe(400);
  });

  it('user activity counts content and last sign-in, unknown user 404', async () => {
    const made = await req('POST', '/api/v1/users', { username: 'busy', email: 'busy@u.test', displayName: 'Busy', password: 'Password123', roleId: 'author' });
    const id = made.json.data.user.id;
    const r = await req('GET', `/api/v1/users/${id}/activity`);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ userId: id, posts: 0, media: 0, comments: 0, revisions: 0, lastLoginAt: null });
    const mine = await req('GET', `/api/v1/users/${adminId}/activity`);
    expect(typeof mine.json.data.lastLoginAt).toBe('string');
    expect((await req('GET', '/api/v1/users/missing/activity')).status).toBe(404);
    expect((await req('GET', `/api/v1/users/${id}/activity`, undefined, '')).status).toBe(401);
  });
});
