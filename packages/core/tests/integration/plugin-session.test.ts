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

// A plugin with `site:session` can recognise a returning visitor (a cart), without ever seeing the cookie.
const plugin = (slug: string) => `module.exports = { register(ctx) {
  ctx.site.page('/${slug}', ({ visitor }) => ({ title: 'V', html: '<p>id=' + visitor + '</p>', sections: [
    { image: { src: '/uploads/2026/lamp.webp', alt: 'A <b>lamp</b>' }, html: '<p>Lamp</p><img src="https://evil.test/x.png">' },
    { image: { src: 'https://evil.test/track.png' } }, { image: { src: '/uploads/../secret' } },
  ] }));
  const r = ctx.createRouter();
  r.get('/me', (req, res) => res.json({ visitor: req.visitor }));
  ctx.mountApiRouter('/', r);
} };`;

describe('plugin visitor id and page images', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const get = (path: string, jar = '') => fetch(`${baseUrl}${path}`, { headers: jar ? { Cookie: jar } : {} });
  const install = async (slug: string, permissions: string[]) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(plugin(slug)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    const on = await fetch(`${baseUrl}/api/v1/plugins/${slug}/toggle`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify({ grantedPermissions: permissions }) });
    expect(on.status).toBe(200);
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-session-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', { siteTitle: 'S', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' });
    cookie = ((await post('/api/v1/auth/login', { email: 'a@s.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    await install('cartshop', ['rest:register', 'site:pages', 'site:session']);
    await install('other', ['rest:register', 'site:pages', 'site:session']);
    await install('plain', ['rest:register', 'site:pages']);
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const idIn = async (res: Response) => /id=([a-f0-9]{32}|null)/.exec(await res.text())?.[1];

  it('gives each browser a stable id that differs between plugins', async () => {
    const first = await get('/cartshop');
    const set = first.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/^mayo_visitor=[a-f0-9]{32};.*HttpOnly.*SameSite=Lax/i);
    const jar = set.split(';')[0]!;
    const id = await idIn(first);
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(jar).not.toContain(id!);
    expect(await idIn(await get('/cartshop', jar))).toBe(id);
    expect(((await (await get('/api/v1/cartshop/me', jar)).json()) as { visitor: string }).visitor).toBe(id);
    expect(await idIn(await get('/other', jar))).not.toBe(id);
  });

  it('sets no cookie and gives no id without the permission', async () => {
    const res = await get('/plain');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await idIn(res)).toBe('null');
    expect((await get('/')).headers.get('set-cookie')).toBeNull();
  });

  it("shows pictures from the site's uploads only", async () => {
    const html = await (await get('/cartshop')).text();
    expect(html).toContain('src="/uploads/2026/lamp.webp"');
    expect(html).not.toContain('evil.test');
    expect(html).not.toContain('/uploads/../secret');
    expect(html).not.toContain('<b>lamp');
  });
});
