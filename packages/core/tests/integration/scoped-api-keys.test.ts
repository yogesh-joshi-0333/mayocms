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
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

const basic = (user: string, token: string) => `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;

describe('scoped API keys and Bearer tokens (tasks 142/143)', () => {
  let dir: string; let server: Server; let baseUrl: string; let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...headers }, body: JSON.stringify(body) });
  const me = (headers: Record<string, string>) => fetch(`${baseUrl}/api/v1/auth/me`, { headers });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-scoped-keys-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    loadEnvConfig(true); resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post('/api/v1/setup/install', {
      siteTitle: 'Scoped', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    expect(install.status).toBe(200);
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    expect(login.status).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });
  afterAll(() => {
    server?.close(); closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    loadEnvConfig(true);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('Bearer token: shown once with prefix, default 90d expiry, hash only at rest', async () => {
    const res = await post('/api/v1/auth/api-tokens', { name: 'reader', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie });
    expect(res.status).toBe(201);
    const created = (await res.json()).data as { id: string; token: string; expiresAt: string; scopes: string[] };
    expect(created.token.startsWith('mayo_pat_')).toBe(true);
    const days = (Date.parse(created.expiresAt) - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(89); expect(days).toBeLessThan(91);
    const row = (await rawQuery('SELECT token_hash AS h, scopes_json AS s FROM application_passwords WHERE id = ?', [created.id]))[0]!;
    expect(row.h).not.toContain(created.token);
    expect(JSON.parse(row.s as string)).toEqual(['posts:read']);
    expect((await me({ Authorization: `Bearer ${created.token}` })).status).toBe(200);
    const list = (await (await fetch(`${baseUrl}/api/v1/auth/api-tokens`, { headers: { Cookie: cookie } })).json()).data as Array<Record<string, unknown>>;
    const item = list.find((i) => i.id === created.id)!;
    expect(item.scopes).toEqual(['posts:read']);
    expect(item.lastUsedAt).toBeTruthy();
    expect(JSON.stringify(item)).not.toContain(created.token);
  });

  it('posts:read token gets 403 TOKEN_SCOPE on POST /content/post, and cannot manage credentials', async () => {
    const created = (await (await post('/api/v1/auth/api-tokens', { name: 'ro', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie })).json()).data as { token: string };
    const res = await post('/api/v1/content/post', { title: 'Nope' }, { Authorization: `Bearer ${created.token}` });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('TOKEN_SCOPE');
    // Scoped super-admin token must not reach super-admin-only surfaces.
    const users = await fetch(`${baseUrl}/api/v1/users`, { headers: { Authorization: `Bearer ${created.token}` } });
    expect(users.status).toBe(403);
    const mint = await post('/api/v1/auth/api-tokens', { name: 'x', password: 'SuperSecret123!', scopes: ['users:manage'] }, { Authorization: `Bearer ${created.token}` });
    expect(mint.status).toBe(403);
    const list = await fetch(`${baseUrl}/api/v1/auth/app-passwords`, { headers: { Authorization: `Bearer ${created.token}` } });
    expect(list.status).toBe(403);
  });

  it('rejects unknown scopes, empty scopes, and expiry over 365 days for Bearer tokens', async () => {
    for (const body of [
      { name: 'a', password: 'SuperSecret123!', scopes: ['nope:read'] },
      { name: 'a', password: 'SuperSecret123!', scopes: [] },
      { name: 'a', password: 'SuperSecret123!', scopes: ['posts:read'], expiresInDays: 366 },
      { name: 'a', password: 'SuperSecret123!', scopes: ['posts:read; DROP'] },
    ]) {
      expect((await post('/api/v1/auth/api-tokens', body, { Cookie: cookie })).status).toBe(400);
    }
  });

  it('expired Bearer token gets 401; rotate kills the old secret at once', async () => {
    const created = (await (await post('/api/v1/auth/api-tokens', { name: 'rot', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie })).json()).data as { id: string; token: string };
    const rotated = await post(`/api/v1/auth/api-tokens/${created.id}/rotate`, { password: 'SuperSecret123!' }, { Cookie: cookie });
    expect(rotated.status).toBe(200);
    const next = (await rotated.json()).data as { token: string; scopes: string[] };
    expect(next.token).not.toBe(created.token);
    expect(next.scopes).toEqual(['posts:read']);
    expect((await me({ Authorization: `Bearer ${created.token}` })).status).toBe(401);
    expect((await me({ Authorization: `Bearer ${next.token}` })).status).toBe(200);
    await rawQuery('UPDATE application_passwords SET expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', created.id]);
    expect((await me({ Authorization: `Bearer ${next.token}` })).status).toBe(401);
  });

  it('scoped application password (Basic) is limited the same way; legacy unscoped keeps full access', async () => {
    const scoped = (await (await post('/api/v1/auth/app-passwords', { name: 'basic-ro', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie })).json()).data as { token: string };
    const res = await post('/api/v1/content/post', { title: 'Nope' }, { Authorization: basic('admin', scoped.token) });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('TOKEN_SCOPE');

    const legacy = (await (await post('/api/v1/auth/app-passwords', { name: 'legacy', password: 'SuperSecret123!' }, { Cookie: cookie })).json()).data as { token: string; scopes: string[] | null };
    expect(legacy.scopes).toBeNull();
    expect((await me({ Authorization: basic('admin', legacy.token) })).status).toBe(200);
    const made = await post('/api/v1/content/post', { title: 'Legacy works' }, { Authorization: basic('admin', legacy.token) });
    expect([200, 201]).toContain(made.status);
  });

  it('malformed stored scopes fail closed; revoke works', async () => {
    const created = (await (await post('/api/v1/auth/api-tokens', { name: 'bad', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie })).json()).data as { id: string; token: string };
    await rawQuery('UPDATE application_passwords SET scopes_json = ? WHERE id = ?', ['{"posts:read":true}', created.id]);
    expect((await me({ Authorization: `Bearer ${created.token}` })).status).toBe(401);
    await rawQuery('UPDATE application_passwords SET scopes_json = ? WHERE id = ?', ['["posts:read"]', created.id]);
    expect((await me({ Authorization: `Bearer ${created.token}` })).status).toBe(200);
    const del = await fetch(`${baseUrl}/api/v1/auth/api-tokens/${created.id}`, { method: 'DELETE', headers: { Cookie: cookie, Origin: baseUrl } });
    expect(del.status).toBe(200);
    expect((await me({ Authorization: `Bearer ${created.token}` })).status).toBe(401);
  });

  it('owner demotion shrinks a scoped credential immediately', async () => {
    // Editor-owned token with posts:create; demote editor to subscriber and the scope stops working.
    const mk = await post('/api/v1/users', { username: 'ed1', email: 'ed1@example.com', displayName: 'Ed One', password: 'Password123!', roleId: 'editor' }, { Cookie: cookie });
    expect([200, 201]).toContain(mk.status);
    const edLogin = await post('/api/v1/auth/login', { email: 'ed1', password: 'Password123!' });
    const edCookie = (edLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const created = (await (await post('/api/v1/auth/api-tokens', { name: 'ed', password: 'Password123!', scopes: ['posts:create'] }, { Cookie: edCookie })).json()).data as { token: string };
    expect((await post('/api/v1/content/post', { title: 'Editor post' }, { Authorization: `Bearer ${created.token}` })).status).toBeLessThan(300);
    await rawQuery("UPDATE users SET role_id = 'subscriber' WHERE username = 'ed1'", []);
    const res = await post('/api/v1/content/post', { title: 'After demotion' }, { Authorization: `Bearer ${created.token}` });
    expect(res.status).toBe(403);
    // Editor could not grant users:manage in the first place.
    const grant = await post('/api/v1/auth/api-tokens', { name: 'esc', password: 'Password123!', scopes: ['users:manage'] }, { Cookie: edCookie });
    expect(grant.status).toBe(400);
  });

  it('rotating an expired Bearer token revives it for 90 days; an expired app password is refused', async () => {
    const bearer = (await (await post('/api/v1/auth/api-tokens', { name: 'dead-bearer', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie })).json()).data as { id: string; token: string };
    await rawQuery('UPDATE application_passwords SET expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', bearer.id]);
    const rotatedBearer = (await (await post(`/api/v1/auth/api-tokens/${bearer.id}/rotate`, { password: 'SuperSecret123!' }, { Cookie: cookie })).json()).data as { token: string; expiresAt: string };
    const days = (Date.parse(rotatedBearer.expiresAt) - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(89); expect(days).toBeLessThan(91);
    expect((await me({ Authorization: `Bearer ${rotatedBearer.token}` })).status).toBe(200);

    const appPw = (await (await post('/api/v1/auth/app-passwords', { name: 'dead-app', password: 'SuperSecret123!', expiresInDays: 1 }, { Cookie: cookie })).json()).data as { id: string; token: string };
    await rawQuery('UPDATE application_passwords SET expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', appPw.id]);
    expect((await me({ Authorization: basic('admin', appPw.token) })).status).toBe(401);
    // Stricter now: rotating an expired app password would silently turn it
    // into a never-expiring credential, so it is refused and stays dead;
    // the owner creates a new one with the expiry they actually want.
    const rotatedApp = await post(`/api/v1/auth/app-passwords/${appPw.id}/rotate`, { password: 'SuperSecret123!' }, { Cookie: cookie });
    expect(rotatedApp.status).toBe(409);
    expect((await rotatedApp.json()).error.code).toBe('CREDENTIAL_EXPIRED');
    expect((await me({ Authorization: basic('admin', appPw.token) })).status).toBe(401);
  });
});
