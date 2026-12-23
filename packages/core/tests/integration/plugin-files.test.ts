import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// R2.3: a plugin keeps private files and hands out signed, short-lived download links.
const PERMS = ['files:private', 'rest:register'];
const CODE = `module.exports = {
  register(ctx) {
    const r = ctx.createRouter();
    const wrap = (fn) => async (q, s) => { try { s.json(await fn(q)); } catch (e) { s.status(400).json({ error: e.message }); } };
    r.post('/put', wrap((q) => ctx.files.put(q.body.name, q.body.content)), { auth: 'settings:manage' });
    r.get('/list', wrap(() => ctx.files.list()), { auth: 'settings:manage' });
    r.post('/link', wrap((q) => ctx.files.signedUrl(q.body.name, q.body.options)), { auth: 'settings:manage' });
    ctx.mountApiRouter('/', r);
  },
};`;

describe('plugin protected downloads (ctx.files)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-pfiles-int-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Files', adminUsername: 'admin', adminEmail: 'a@f.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@f.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const zip = new AdmZip();
    zip.addFile('vault/plugin.json', Buffer.from(JSON.stringify({ slug: 'vault', name: 'Vault', version: '1.0.0', entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('vault/index.cjs', Buffer.from(CODE));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'vault.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/vault/toggle', { grantedPermissions: PERMS })).status).toBe(200);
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

  it('stores a file outside uploads and serves it only through a signed link', async () => {
    const content = Buffer.from('chapter one').toString('base64');
    expect(await (await send('POST', '/api/v1/vault/put', { name: 'book.pdf', content })).json()).toEqual({ name: 'book.pdf', size: 11 });
    expect(existsSync(join(siteDir, 'data', 'private-files', 'vault', 'book.pdf'))).toBe(true);
    expect(await (await send('GET', '/api/v1/vault/list')).json()).toEqual([{ name: 'book.pdf', size: 11 }]);
    expect((await send('POST', '/api/v1/vault/put', { name: '../escape.txt', content })).status).toBe(400);
    expect((await send('POST', '/api/v1/vault/link', { name: 'missing.pdf' })).status).toBe(400);

    const link = (await (await send('POST', '/api/v1/vault/link', { name: 'book.pdf', options: { ttlSeconds: 60 } })).json()) as { url: string; expiresAt: string };
    expect(link.url).toMatch(/^\/api\/v1\/downloads\/[\w-]+\.[\w-]+$/);
    const res = await fetch(`${baseUrl}${link.url}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="book.pdf"');
    expect(await res.text()).toBe('chapter one');

    // Deactivated plugin: its links stop working.
    expect((await send('POST', '/api/v1/plugins/vault/toggle', {})).status).toBe(200);
    expect((await fetch(`${baseUrl}${link.url}`)).status).toBe(404);
  });
});
