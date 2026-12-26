import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Plugin REST routes declare who may call them ({ auth: 'public' | 'user' | '<permission>' });
// Mayo enforces it before plugin code runs and hands the handler a safe req.user.

const PLUGIN = `
module.exports = {
  register(ctx) {
    const r = ctx.createRouter();
    r.get('/open', (req, res) => res.json({ user: req.user }));
    r.get('/me', (req, res) => res.json({ user: req.user }), { auth: 'user' });
    r.post('/admin', (req, res) => res.json({ ok: true, by: req.user.username }), { auth: 'settings:manage' });
    ctx.mountApiRouter('/', r);
  },
};`;

describe('plugin route auth and req.user', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookies[who] ?? '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string, email: string, password: string) => {
    const res = await send('nobody', 'POST', '/api/v1/auth/login', { email, password });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const install = (slug: string, code: string) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions: ['rest:register'] })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.admin ?? '' }, body: form });
  };
  const activate = (slug: string) => send('admin', 'POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: ['rest:register'] });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-route-auth-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('nobody', 'POST', '/api/v1/setup/install', { siteTitle: 'Auth', adminUsername: 'admin', adminEmail: 'admin@auth.test', adminPassword: 'Password123' });
    await login('admin', 'admin@auth.test', 'Password123');
    expect((await send('admin', 'POST', '/api/v1/users', { username: 'writer', email: 'writer@auth.test', displayName: 'Writer', password: 'Password123!', roleId: 'author' })).status).toBe(201);
    await login('author', 'writer@auth.test', 'Password123!');
    expect((await install('guarded', PLUGIN)).status).toBe(201);
    expect((await activate('guarded')).status).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('public routes stay open and see req.user = null for visitors', async () => {
    const res = await send('nobody', 'GET', '/api/v1/guarded/open');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: null });
  });

  it("'user' routes need a session and get a safe user copy", async () => {
    expect((await send('nobody', 'GET', '/api/v1/guarded/me')).status).toBe(401);
    const res = await send('author', 'GET', '/api/v1/guarded/me');
    expect(res.status).toBe(200);
    const { user } = (await res.json()) as { user: Record<string, unknown> };
    expect(user.username).toBe('writer');
    expect(user.roleId).toBe('author');
    expect(Object.keys(user).sort()).toEqual(['displayName', 'id', 'permissions', 'roleId', 'username']);
  });

  it('permission routes refuse users without it', async () => {
    expect((await send('nobody', 'POST', '/api/v1/guarded/admin', {})).status).toBe(401);
    expect((await send('author', 'POST', '/api/v1/guarded/admin', {})).status).toBe(403);
    const ok = await send('admin', 'POST', '/api/v1/guarded/admin', {});
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, by: 'admin' });
  });

  it('an invalid auth option stops activation', async () => {
    const bad = `module.exports = { register(ctx) { const r = ctx.createRouter(); r.get('/x', (q, s) => s.json({}), { auth: '*' }); ctx.mountApiRouter('/', r); } };`;
    expect((await install('badauth', bad)).status).toBe(201);
    expect((await activate('badauth')).status).toBeGreaterThanOrEqual(400);
  });

  it('a write route without an explicit auth option stops activation (R-03)', async () => {
    const noAuth = `module.exports = { register(ctx) { const r = ctx.createRouter(); r.post('/x', (q, s) => s.json({}));  ctx.mountApiRouter('/', r); } };`;
    expect((await install('noauthwrite', noAuth)).status).toBe(201);
    expect((await activate('noauthwrite')).status).toBeGreaterThanOrEqual(400);
    const ok = `module.exports = { register(ctx) { const r = ctx.createRouter(); r.get('/g', (q, s) => s.json({})); r.post('/x', (q, s) => s.json({}), { auth: 'public' }); ctx.mountApiRouter('/', r); } };`;
    expect((await install('explicitwrite', ok)).status).toBe(201);
    expect((await activate('explicitwrite')).status).toBe(200);
  });

  it('a write route with auth: null, or a method that is not get/post/put/patch/delete, stops activation', async () => {
    const nullAuth = `module.exports = { register(ctx) { const r = ctx.createRouter(); r.post('/x', (q, s) => s.json({}), { auth: null }); ctx.mountApiRouter('/', r); } };`;
    expect((await install('nullauthwrite', nullAuth)).status).toBe(201);
    expect((await activate('nullauthwrite')).status).toBeGreaterThanOrEqual(400);
    for (const method of ['all', 'use', 'param']) {
      const forged = `module.exports = { register(ctx) { ctx.mountApiRouter('/', { _routes: [{ method: '${method}', path: '/x', idx: 0, auth: 'public' }] }); } };`;
      expect((await install(`forged-${method}`, forged)).status).toBe(201);
      expect((await activate(`forged-${method}`)).status, method).toBeGreaterThanOrEqual(400);
    }
  });
});
