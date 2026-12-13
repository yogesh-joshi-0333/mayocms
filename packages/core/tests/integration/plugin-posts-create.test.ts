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

const PERMS = ['rest:register', 'posts:write', 'hooks:save_post'];
// The save_post handler creates a post itself: that must not set off save_post again for ever.
const CODE = `const seen = []; let echo = false; module.exports = { register(ctx) {
  ctx.hooks.on('save_post', async (p) => { seen.push(p.title); if (echo && p.title === 'Trigger') await ctx.posts.create({ title: 'Echo' }); });
  const r = ctx.createRouter();
  r.post('/make', async (q, s) => { try { echo = Boolean(q.body.echo); s.json(await ctx.posts.create({ title: q.body.title })); } catch (e) { s.status(400).json({ error: e.message }); } }, { auth: 'settings:manage' });
  r.get('/seen', (q, s) => s.json(seen), { auth: 'settings:manage' });
  ctx.mountApiRouter('/', r); } };`;

describe('ctx.posts.create', () => {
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
  const make = async (title: string, echo = false) => {
    const res = await send('POST', '/api/v1/maker/make', { title, echo });
    return { status: res.status, post: (await res.json()) as { id: string; title: string; status: string; error?: string } };
  };
  const stored = async (id: string) => ((await (await send('GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: { slug: string; status: string; author: { id: string } } } }).data.post;
  const titles = async () => ((await (await send('GET', '/api/v1/content/post?limit=50&status=all')).json()) as { data: { items: Array<{ title: string }> } }).data.items.map((p) => p.title);
  const seen = async () => (await (await send('GET', '/api/v1/maker/seen')).json()) as string[];
  const settle = () => new Promise((r) => setTimeout(r, 500));

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-create-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'P', adminUsername: 'admin', adminEmail: 'a@p.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@p.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    adminId = ((await login.json()) as { data: { user: { id: string } } }).data.user.id;

    const zip = new AdmZip();
    zip.addFile('maker/plugin.json', Buffer.from(JSON.stringify({ slug: 'maker', name: 'Maker', version: '1.0.0', entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('maker/index.cjs', Buffer.from(CODE));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'maker.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/maker/toggle', { grantedPermissions: PERMS })).status).toBe(200);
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

  it('creates a draft owned by the signed-in user, with a free slug, and tells listeners', async () => {
    const first = await make('Plugin Draft!');
    expect(first.status, first.post.error).toBe(200);
    expect(first.post).toMatchObject({ title: 'Plugin Draft!', status: 'draft' });
    const second = await make('Plugin Draft!');
    expect(await stored(first.post.id)).toMatchObject({ slug: 'plugin-draft', status: 'draft', author: { id: adminId } });
    expect((await stored(second.post.id)).slug).toBe('plugin-draft-2');
    // A title without Latin letters still gets a usable slug.
    expect((await stored((await make('नमस्ते')).post.id)).slug).toMatch(/^item-/);
    await settle();
    expect(await seen()).toContain('Plugin Draft!');
    expect((await make('   ')).status).toBe(400);
  });

  it('a save_post handler that creates a post does not loop', async () => {
    expect((await make('Trigger', true)).status).toBe(200);
    await settle();
    await settle();
    expect((await titles()).filter((t) => t === 'Echo')).toHaveLength(1);
    expect(await seen()).not.toContain('Echo');
  });
});
