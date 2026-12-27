import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetAuditPermissionCheck } from '../../src/server/services/audit/audit-log-service.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Audit log: reading it, checking it and exporting it need `audit:read`, not the right to manage users.
describe('audit:read permission', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-auditperm-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Audit', adminUsername: 'owner', adminEmail: 'owner@audit.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@audit.test', 'Password123');
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a custom role with audit:read can read, verify and export the log but cannot manage users', async () => {
    const role = await call('owner', 'POST', '/api/v1/users/roles', { name: 'Auditor', permissions: ['posts:read', 'audit:read'] });
    expect(role.status).toBe(201);
    const made = await call('owner', 'POST', '/api/v1/users', { username: 'auditor', email: 'auditor@audit.test', displayName: 'Auditor', password: 'Password123!', roleId: 'auditor' });
    expect(made.status).toBe(201);
    await login('auditor', 'auditor@audit.test', 'Password123!');
    for (const path of ['/api/v1/audit', '/api/v1/audit/verify', '/api/v1/audit/export']) {
      expect((await call('auditor', 'GET', path)).status, path).toBe(200);
    }
    expect((await call('auditor', 'GET', '/api/v1/users')).status).toBe(403);
  });

  it('a role with users:manage but without audit:read cannot read the log', async () => {
    const role = await call('owner', 'POST', '/api/v1/users/roles', { name: 'People', permissions: ['users:manage'] });
    expect(role.status).toBe(201);
    expect((await call('owner', 'POST', '/api/v1/users', { username: 'people', email: 'people@audit.test', displayName: 'People', password: 'Password123!', roleId: 'people' })).status).toBe(201);
    await login('people', 'people@audit.test', 'Password123!');
    expect((await call('people', 'GET', '/api/v1/audit')).status).toBe(403);
  });

  it('the built-in admin role has audit:read by default', async () => {
    expect((await call('owner', 'POST', '/api/v1/users', { username: 'adm', email: 'adm@audit.test', displayName: 'Adm', password: 'Password123!', roleId: 'admin' })).status).toBe(201);
    await login('adm', 'adm@audit.test', 'Password123!');
    expect((await call('adm', 'GET', '/api/v1/audit')).status).toBe(200);
  });

  it('a site made before audit:read existed gets it for roles that could manage users', async () => {
    const conn = getDatabase(process.env.DATABASE_PATH!);
    const sql = sqlFor(conn);
    await sql.run('DELETE FROM role_permissions WHERE permission_id = ?', ['audit:read']);
    await sql.run('DELETE FROM permissions WHERE id = ?', ['audit:read']);
    resetAuditPermissionCheck(conn);
    expect((await call('owner', 'GET', '/api/v1/audit')).status).toBe(200);
    await login('adm', 'adm@audit.test', 'Password123!');
    expect((await call('adm', 'GET', '/api/v1/audit')).status).toBe(200);
    expect((await sql.all('SELECT 1 AS x FROM permissions WHERE id = ?', ['audit:read'])).length).toBe(1);
  });
});
