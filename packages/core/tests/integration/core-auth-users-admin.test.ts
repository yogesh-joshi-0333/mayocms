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
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Users & roles admin leftovers: resend invite, required-2FA policy,
// suspend ends sessions for good, role id shape, empty updates refused.
describe('core users and roles admin', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, cookie = '', headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (email: string, password: string) => {
    const res = await send('POST', '/api/v1/auth/login', { email, password });
    return { status: res.status, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
  };
  const userId = async (username: string) => {
    const items = (await (await send('GET', `/api/v1/users?search=${username}`, undefined, adminCookie)).json()).data.items as Array<{ id: string; username: string }>;
    return items.find((u) => u.username === username)!.id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-authusers-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    resetLoginRateLimits();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'owner', adminEmail: 'owner@users.test', adminPassword: 'Password123' });
    adminCookie = (await login('owner', 'Password123')).cookie;
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('resends an invitation to a pending user and refuses for an active one', async () => {
    const invited = await send('POST', '/api/v1/users/invite', { email: 'pending@users.test', roleId: 'author' }, adminCookie);
    expect(invited.status).toBe(201);
    const id = (await invited.json()).data.user.id as string;
    const resent = await send('POST', `/api/v1/users/${id}/resend-invite`, {}, adminCookie);
    expect(resent.status).toBe(200);
    const body = await resent.json();
    expect(body.data.emailed).toBe(false);
    expect(body.data.inviteLink).toContain('/admin/reset-password?token=');
    expect(resent.headers.get('cache-control')).toContain('no-store');
    const ownerId = await userId('owner');
    expect((await send('POST', `/api/v1/users/${ownerId}/resend-invite`, {}, adminCookie)).status).toBe(409);
    expect((await send('POST', '/api/v1/users/nope/resend-invite', {}, adminCookie)).status).toBe(404);
  });

  it('reads and saves the required two-factor roles, refusing unknown roles', async () => {
    const before = await send('GET', '/api/v1/users/mfa-policy', undefined, adminCookie);
    expect(before.status).toBe(200);
    expect((await before.json()).data.requiredRoles).toEqual([]);
    const saved = await send('PUT', '/api/v1/users/mfa-policy', { requiredRoles: ['editor', 'editor', 'admin'] }, adminCookie);
    expect(saved.status).toBe(200);
    expect((await saved.json()).data.requiredRoles).toEqual(['editor', 'admin']);
    expect((await send('PUT', '/api/v1/users/mfa-policy', { requiredRoles: ['no-such-role'] }, adminCookie)).status).toBe(422);
    const after = await send('GET', '/api/v1/users/mfa-policy', undefined, adminCookie);
    expect((await after.json()).data.requiredRoles).toEqual(['editor', 'admin']);
    // An editor without two-factor is now gated to the auth endpoints.
    await send('POST', '/api/v1/users', { username: 'ed1', email: 'ed1@users.test', displayName: 'Ed', password: 'Password123!', roleId: 'editor' }, adminCookie);
    const ed = await login('ed1', 'Password123!');
    expect(ed.status).toBe(200);
    expect((await send('GET', '/api/v1/users/roles', undefined, ed.cookie)).status).toBe(403);
    expect((await send('PUT', '/api/v1/users/mfa-policy', { requiredRoles: [] }, adminCookie)).status).toBe(200);
  });

  it('suspending a user ends their sessions even after reactivation', async () => {
    await send('POST', '/api/v1/users', { username: 'sam', email: 'sam@users.test', displayName: 'Sam', password: 'Password123!', roleId: 'author' }, adminCookie);
    const sam = await login('sam', 'Password123!');
    expect((await send('GET', '/api/v1/auth/me', undefined, sam.cookie)).status).toBe(200);
    const id = await userId('sam');
    expect((await send('PATCH', `/api/v1/users/${id}`, { status: 'suspended' }, adminCookie)).status).toBe(200);
    expect((await send('GET', '/api/v1/auth/me', undefined, sam.cookie)).status).toBe(401);
    expect((await send('PATCH', `/api/v1/users/${id}`, { status: 'active' }, adminCookie)).status).toBe(200);
    expect((await send('GET', '/api/v1/auth/me', undefined, sam.cookie)).status).toBe(401);
  });

  it('an admin-set password ends application passwords too', async () => {
    const sam = await login('sam', 'Password123!');
    const made = await send('POST', '/api/v1/auth/app-passwords', { name: 'script', password: 'Password123!' }, sam.cookie);
    expect(made.status).toBe(201);
    const token = (await made.json()).data.token as string;
    const basic = `Basic ${Buffer.from(`sam:${token}`).toString('base64')}`;
    const me = () => fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Authorization: basic, Origin: baseUrl } });
    expect((await me()).status).toBe(200);
    const id = await userId('sam');
    expect((await send('PATCH', `/api/v1/users/${id}`, { password: 'NewPassword123!' }, adminCookie)).status).toBe(200);
    expect((await me()).status).toBe(401);
  });

  it('refuses malformed role ids and empty updates', async () => {
    for (const id of ['-lead', 'trail-', 'two--hyphens']) {
      const res = await send('POST', '/api/v1/users/roles', { id, name: 'Bad Role', permissions: [] }, adminCookie);
      expect(res.status).toBe(400);
    }
    const id = await userId('sam');
    expect((await send('PATCH', `/api/v1/users/${id}`, {}, adminCookie)).status).toBe(400);
    expect((await send('PATCH', '/api/v1/users/roles/editor', {}, adminCookie)).status).toBe(400);
  });

  it('role reads carry a stable ETag and stale If-Match writes answer 412 (task 141)', async () => {
    const made = await send('POST', '/api/v1/users/roles', { id: 'etag-role', name: 'ETag Role', permissions: ['posts:read'] }, adminCookie);
    expect(made.status).toBe(201);
    const first = await send('GET', '/api/v1/users/roles/etag-role', undefined, adminCookie);
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    // Stable across reads (not the per-answer weak validator), and revalidates.
    const again = await send('GET', '/api/v1/users/roles/etag-role', undefined, adminCookie, { 'If-None-Match': etag! });
    expect(again.status).toBe(304);
    // A stale writer is refused and changes nothing.
    const stale = await send('PATCH', '/api/v1/users/roles/etag-role', { name: 'Stale Name' }, adminCookie, { 'If-Match': '"stale"' });
    expect(stale.status).toBe(412);
    expect((await stale.json()).error.code).toBe('PRECONDITION_FAILED');
    const stalePerms = await send('POST', '/api/v1/users/roles/etag-role/permissions', { add: ['posts:create'] }, adminCookie, { 'If-Match': '"stale"' });
    expect(stalePerms.status).toBe(412);
    const after = await send('GET', '/api/v1/users/roles/etag-role', undefined, adminCookie);
    expect((await after.json()).data).toMatchObject({ name: 'ETag Role', permissions: ['posts:read'] });
    // The current ETag passes; no header keeps the old behaviour.
    expect((await send('PATCH', '/api/v1/users/roles/etag-role', { name: 'Fresh Name' }, adminCookie, { 'If-Match': etag! })).status).toBe(200);
    expect((await send('PATCH', '/api/v1/users/roles/etag-role', { name: 'No Header' }, adminCookie)).status).toBe(200);
  });
});
