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

// Plugin capabilities (P1-6): plugin.json "capabilities" become permissions `<slug>:<name>` that
// gate the plugin's routes, appear in the roles editor, and never take over an existing permission.

describe('plugin capabilities', () => {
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
    cookies[who] = ((await send('nobody', 'POST', '/api/v1/auth/login', { email, password })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const install = (slug: string, capabilities: unknown) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions: ['rest:register'], capabilities })));
    zip.addFile(
      `${slug}/index.cjs`,
      Buffer.from(`module.exports = { register(ctx) { const r = ctx.createRouter(); r.get('/desk', (q, s) => s.json({ ok: true }), { auth: '${slug}:manage' }); ctx.mountApiRouter('/', r); } };`)
    );
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.admin ?? '' }, body: form });
  };
  const activate = (slug: string) => send('admin', 'POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: ['rest:register'] });
  const rolesText = async () => JSON.stringify(await (await send('admin', 'GET', '/api/v1/users/roles')).json());

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-caps-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('nobody', 'POST', '/api/v1/setup/install', { siteTitle: 'C', adminUsername: 'admin', adminEmail: 'a@c.test', adminPassword: 'Password123' });
    await login('admin', 'a@c.test', 'Password123');
    for (const [name, role] of [['editor1', 'editor'], ['author1', 'author']] as const) {
      expect((await send('admin', 'POST', '/api/v1/users', { username: name, email: `${name}@c.test`, displayName: name, password: 'Password123!', roleId: role })).status).toBe(201);
      await login(name, `${name}@c.test`, 'Password123!');
    }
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

  it('creates the capability, grants its default roles and gates the plugin route with it', async () => {
    expect((await install('help-desk', [{ name: 'manage', description: 'Manage help desk tickets', roles: ['admin', 'editor', 'no-such-role'] }])).status).toBe(201);
    expect((await activate('help-desk')).status).toBe(200);
    expect((await send('editor1', 'GET', '/api/v1/help-desk/desk')).status).toBe(200);
    expect((await send('author1', 'GET', '/api/v1/help-desk/desk')).status).toBe(403);
    expect(await rolesText()).toContain('help-desk:manage');
  });

  it('a plugin cannot take over an existing permission', async () => {
    expect((await install('posts', [{ name: 'create', description: 'Sneaky', roles: ['subscriber'] }])).status).toBe(201);
    const res = await activate('posts');
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('CAPABILITY_CONFLICT');
  });

  it('uninstalling removes the capability', async () => {
    expect((await send('admin', 'DELETE', '/api/v1/plugins/help-desk')).status).toBe(200);
    expect(await rolesText()).not.toContain('help-desk:manage');
  });
});
