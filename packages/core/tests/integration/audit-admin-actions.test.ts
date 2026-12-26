import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { listAudit, verifyAuditLog } from '../../src/server/services/audit/audit-log-service.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Audit log records admin role/user changes', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-audit-adm-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Complete setup first
    const setupRes = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Auth Test Site',
        tagline: 'Testing RBAC',
        adminUsername: 'superadmin',
        adminEmail: 'admin@test.local',
        adminPassword: 'Password123',
        databaseType: 'sqlite',
      }),
    });
    expect(setupRes.status).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('records role and user changes in a verifiable chain', async () => {
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'Password123' }),
    });
    const cookie = extractCookie(login.headers.get('set-cookie'));
    const h = { 'Content-Type': 'application/json', Cookie: cookie };
    const created = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ username: 'writer1', email: 'writer1@test.local', displayName: 'Jane Writer', password: 'AuthorPass123', roleId: 'author' }),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { data: { user: { id: string } } }).data.user.id;
    const patched = await fetch(`${baseUrl}/api/v1/users/${id}`, { method: 'PATCH', headers: h, body: JSON.stringify({ roleId: 'editor' }) });
    expect(patched.status).toBe(200);
    const del = await fetch(`${baseUrl}/api/v1/users/${id}`, { method: 'DELETE', headers: h });
    expect(del.status).toBe(200);

    const db = getDatabase().db as never;
    const entries = await listAudit(db);
    expect(entries.map((e) => e.action)).toEqual(['auth.login', 'user.created', 'user.role_changed', 'user.deleted']);
    expect(entries[1]).toMatchObject({ targetType: 'user', targetId: 'writer1', details: { fields: ['displayName', 'email', 'password', 'roleId', 'username'] } });
    expect(JSON.stringify(entries)).not.toContain('AuthorPass123');
    expect(entries[2]).toMatchObject({ targetType: 'user', targetId: id, details: { from: 'author', to: 'editor' } });
    expect(await verifyAuditLog(db)).toEqual({ ok: true, count: 4 });

    const cookieH = { Cookie: cookie };
    const listed = (await (await fetch(`${baseUrl}/api/v1/audit?limit=1`, { headers: cookieH })).json()) as { data: { items: { action: string }[]; nextAfterSeq: number | null } };
    expect(listed.data.items.map((e) => e.action)).toEqual(['auth.login']);
    expect(listed.data.nextAfterSeq).toBe(1);
    const verified = (await (await fetch(`${baseUrl}/api/v1/audit/verify`, { headers: cookieH })).json()) as { data: { ok: boolean; count: number } };
    expect(verified.data).toEqual({ ok: true, count: 4 });
    const newest = (await (await fetch(`${baseUrl}/api/v1/audit?order=newest&limit=2`, { headers: cookieH })).json()) as { data: { items: { action: string; actorId: string }[]; names: Record<string, string>; nextBeforeSeq: number } };
    expect(newest.data.items.map((e) => e.action)).toEqual(['user.deleted', 'user.role_changed']);
    expect(newest.data.names[newest.data.items[0]!.actorId]).toBeTruthy();
    const older = (await (await fetch(`${baseUrl}/api/v1/audit?order=newest&limit=2&beforeSeq=${newest.data.nextBeforeSeq}`, { headers: cookieH })).json()) as typeof newest;
    expect(older.data.items.map((e) => e.action)).toEqual(['user.created', 'auth.login']);
    const csv = await (await fetch(`${baseUrl}/api/v1/audit/export`, { headers: cookieH })).text();
    expect(csv.split('\n')[0]).toBe('seq,at,actorId,action,targetType,targetId,details,prevHash,hash');
    expect(csv).toContain('user.deleted');
    const nd = await (await fetch(`${baseUrl}/api/v1/audit/export?format=ndjson`, { headers: cookieH })).text();
    expect(nd.trim().split('\n').map((l) => JSON.parse(l).action)).toEqual(['auth.login', 'user.created', 'user.role_changed', 'user.deleted', 'audit.exported']);
    expect((await fetch(`${baseUrl}/api/v1/audit`)).status).toBe(401);
    await fetch(`${baseUrl}/api/v1/audit`, { method: 'DELETE', headers: cookieH });
    expect(await verifyAuditLog(db)).toEqual({ ok: true, count: 6 });
  });

  it('records failed sign-ins (no password) and settings changes (keys only)', async () => {
    const before = (await listAudit(getDatabase().db as never)).length;
    const bad = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Admin@Test.local', password: 'WrongPass999' }),
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const ok = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'Password123' }),
    });
    const h = { 'Content-Type': 'application/json', Cookie: extractCookie(ok.headers.get('set-cookie')) };
    const saved = await fetch(`${baseUrl}/api/v1/settings`, { method: 'PATCH', headers: h, body: JSON.stringify({ siteTagline: 'Secret-ish tagline' }) });
    expect(saved.status).toBe(200);
    const entries = (await listAudit(getDatabase().db as never, { limit: 100 })).slice(before);
    expect(entries.map((e) => e.action)).toEqual(['auth.login_failed', 'auth.login', 'settings.updated']);
    expect(entries[0]).toMatchObject({ actorId: null, targetId: 'admin@test.local', details: { reason: expect.any(String) } });
    expect(JSON.stringify(entries)).not.toContain('WrongPass999');
    expect(entries[2]?.details).toEqual({ keys: ['site_tagline'] });
    expect(await verifyAuditLog(getDatabase().db as never)).toMatchObject({ ok: true });
  });
});
