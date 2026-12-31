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

describe('core r11 auth/users8', () => {
  let siteDir: string; let server: Server; let baseUrl: string; let cookie = ''; let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const req = async (method: string, path: string, body?: unknown, ck = cookie) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: ck }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const makeUser = async (username: string, roleId = 'author') => {
    const r = await req('POST', '/api/v1/users', { username, email: `${username}@u.test`, displayName: username, password: 'Password123', roleId });
    expect(r.status).toBe(201);
    return r.json.data.user.id as string;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r11-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await req('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' }, '');
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'admin', password: 'Password123' }) });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    await login.json(); adminId = ((await req('GET', '/api/v1/auth/me')).json).data.user.id;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('list carries security counts; role members are paged', async () => {
    await makeUser('listed');
    const list = await req('GET', '/api/v1/users?search=listed');
    const item = list.json.data.items[0];
    expect(item).toMatchObject({ twoFactorEnabled: false, passkeyCount: 0, appPasswordCount: 0 });
    expect(typeof item.sessionCount).toBe('number');
    const members = await req('GET', '/api/v1/users/roles/author/users?perPage=1');
    expect(members.status).toBe(200);
    expect(members.json.data.items).toHaveLength(1);
    expect(members.json.data.total).toBeGreaterThanOrEqual(1);
    expect((await req('GET', '/api/v1/users/roles/nope/users')).status).toBe(404);
  });

  it('admin sends a password-reset link only to active accounts, without leaking it', async () => {
    const id = await makeUser('resetme');
    const ok = await req('POST', `/api/v1/users/${id}/send-password-reset`, {});
    expect(ok.status).toBe(200);
    expect(ok.json.data).toMatchObject({ sent: true });
    expect(JSON.stringify(ok.json)).not.toContain('token=');
    expect(ok.headers.get('cache-control')).toContain('no-store');
    const invite = await req('POST', '/api/v1/users/invite', { email: 'pend@u.test', roleId: 'author' });
    const pendingId = invite.json.data.user.id;
    expect((await req('POST', `/api/v1/users/${pendingId}/send-password-reset`, {})).status).toBe(409);
    expect((await req('POST', '/api/v1/users/missing/send-password-reset', {})).status).toBe(404);
    expect((await req('POST', `/api/v1/users/${id}/send-password-reset`, {}, '')).status).toBe(401);
  });

  it('cancelling a pending invitation kills its link but keeps the account', async () => {
    const invite = await req('POST', '/api/v1/users/invite', { email: 'cancel@u.test', roleId: 'author' });
    const id = invite.json.data.user.id; const link = invite.json.data.inviteLink as string;
    expect(link).toContain('token=');
    const cancelled = await req('POST', `/api/v1/users/${id}/cancel-invite`, {});
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.data.cancelledLinks).toBeGreaterThanOrEqual(1);
    const token = new URL(link).searchParams.get('token');
    const confirm = await req('POST', '/api/v1/auth/password-reset/confirm', { token, password: 'NewPassword123' }, '');
    expect(confirm.status).toBeGreaterThanOrEqual(400);
    const list = await req('GET', '/api/v1/users?search=cancel@');
    expect(list.json.data.items[0].status).toBe('pending');
    const active = await makeUser('notpending');
    expect((await req('POST', `/api/v1/users/${active}/cancel-invite`, {})).status).toBe(409);
  });

  it('bulk delete deletes per row and skips self, unknown and content owners without reassign', async () => {
    const a = await makeUser('gone1'); const b = await makeUser('gone2');
    const r = await req('POST', '/api/v1/users/bulk-delete', { ids: [a, b, adminId, 'missing', a] });
    expect(r.status).toBe(200);
    expect(r.json.data.deleted).toBe(2);
    const codes = Object.fromEntries(r.json.data.results.map((x: any) => [x.id, x.code ?? x.status]));
    expect(codes[adminId]).toBe('CANNOT_DELETE_SELF');
    expect(codes.missing).toBe('USER_NOT_FOUND');
    expect((await req('GET', '/api/v1/users?search=gone1')).json.data.total).toBe(0);
    expect((await req('POST', '/api/v1/users/bulk-delete', { ids: [] })).status).toBe(400);
    expect((await req('POST', '/api/v1/users/bulk-delete', { ids: [adminId], reassignTo: 'missing' })).status).toBe(400);
  });

  it('expired application passwords can be cleared in one go, live ones stay', async () => {
    const created = await req('POST', '/api/v1/auth/app-passwords', { name: 'old', password: 'Password123', expiresInDays: 1 });
    expect(created.status).toBe(201);
    const live = await req('POST', '/api/v1/auth/app-passwords', { name: 'live', password: 'Password123' });
    expect(live.status).toBe(201);
    // rawQuery, not the SQLite file: this suite also runs on PostgreSQL/MySQL.
    await rawQuery("UPDATE application_passwords SET expires_at = '2000-01-01T00:00:00.000Z' WHERE name = 'old'");
    const cleared = await req('DELETE', '/api/v1/auth/app-passwords/expired');
    expect(cleared.status).toBe(200);
    expect(cleared.json.data.deleted).toBe(1);
    const list = await req('GET', '/api/v1/auth/app-passwords');
    expect(list.json.data.map((x: any) => x.name)).toEqual(['live']);
    expect((await req('DELETE', '/api/v1/auth/app-passwords/expired')).json.data.deleted).toBe(0);
  });
});
