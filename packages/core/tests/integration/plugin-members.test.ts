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
import { grantLevel, listLevels } from '../../src/server/services/plugins/plugin-members.js';

// R2 item 7: membership levels plugins grant and check (ctx.members), with expiry. Levels are shared
// between plugins; only the granting plugin can change or revoke one.

const routes = (prefix: string) => `module.exports = {
  register(ctx) {
    const r = ctx.createRouter();
    const run = (fn) => async (q, s) => { try { s.json({ result: await fn(q) }); } catch (e) { s.status(400).json({ error: e.message }); } };
    r.post('/grant', run((q) => ctx.members.grant(q.body.userId || q.user.id, q.body.level, q.body.options)), { auth: 'user' });
    r.post('/revoke', run((q) => ctx.members.revoke(q.user.id, q.body.level)), { auth: 'user' });
    r.post('/has', run((q) => ctx.members.has(q.user.id, q.body.level)), { auth: 'user' });
    r.get('/list', run((q) => ctx.members.list(q.user.id)), { auth: 'user' });
    ctx.mountApiRouter('/', r);
  },
};
// ${prefix}`;

describe('plugin members (ctx.members)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const call = async (plugin: string, action: string, body?: unknown) => {
    const res = await send(body === undefined ? 'GET' : 'POST', `/api/v1/${plugin}/${action}`, body);
    return { status: res.status, body: (await res.json()) as { result?: unknown; error?: string } };
  };
  const install = async (slug: string, perms: string[]) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions: perms })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(routes(slug)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: perms })).status).toBe(200);
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-members-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Members', adminUsername: 'admin', adminEmail: 'a@p.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@p.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    adminId = ((await (await send('GET', '/api/v1/auth/me')).json()) as { data: { user?: { id: string }; id?: string } }).data.user?.id ?? '';
    await install('club', ['rest:register', 'members:read', 'members:grant']);
    await install('courses', ['rest:register', 'members:read']);
  }, 60_000);

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true });
  });

  it('grants a level one plugin can check from another', async () => {
    const granted = await call('club', 'grant', { level: 'gold' });
    expect(granted.status).toBe(200);
    expect(granted.body.result).toMatchObject({ level: 'gold', plugin: 'club', expiresAt: null });
    expect((await call('courses', 'has', { level: 'gold' })).body.result).toBe(true);
    expect((await call('courses', 'has', { level: 'silver' })).body.result).toBe(false);
    const list = (await call('courses', 'list')).body.result as { level: string }[];
    expect(list.map((l) => l.level)).toEqual(['gold']);
  });

  it('needs members:grant to grant or revoke', async () => {
    const res = await call('courses', 'grant', { level: 'vip' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/members:grant/);
    expect((await call('courses', 'revoke', { level: 'gold' })).status).toBe(400);
    expect((await call('courses', 'has', { level: 'gold' })).body.result).toBe(true);
    // Another plugin cannot take over a live level granted by "club".
    await expect(grantLevel('courses', adminId, 'gold')).rejects.toThrow(/granted by plugin "club"/);
  });

  it('refuses bad input: level names, past expiry, unknown users', async () => {
    expect((await call('club', 'grant', { level: 'Gold Plan' })).body.error).toMatch(/level must be/);
    expect((await call('club', 'grant', { level: 'old', options: { expiresAt: '2001-01-01T00:00:00Z' } })).body.error).toMatch(/future/);
    expect((await call('club', 'grant', { level: 'gold', userId: 'no-such-user' })).body.error).toMatch(/no user/);
  });

  it('expires levels and revokes only its own', async () => {
    const soon = new Date(Date.now() + 1500).toISOString();
    expect((await call('club', 'grant', { level: 'trial', options: { expiresAt: soon } })).status).toBe(200);
    expect((await call('club', 'has', { level: 'trial' })).body.result).toBe(true);
    await new Promise((r) => setTimeout(r, 1700));
    expect((await call('club', 'has', { level: 'trial' })).body.result).toBe(false);
    expect((await listLevels(adminId)).map((l) => l.level)).toEqual(['gold']);
    expect((await call('club', 'revoke', { level: 'gold' })).body.result).toBe(true);
    expect((await call('club', 'revoke', { level: 'gold' })).body.result).toBe(false);
    expect((await call('courses', 'has', { level: 'gold' })).body.result).toBe(false);
  });
});
