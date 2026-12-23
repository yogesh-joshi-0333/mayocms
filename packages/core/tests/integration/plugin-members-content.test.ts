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
import { restrictPost } from '../../src/server/services/plugins/plugin-members.js';
import { getPost, getPosts } from '../../src/server/theme-api.js';

// R2 item 7 slice 2: content restricted by member level. A members-only post a plugin restricts to
// levels is locked for signed-in users without one of them (REST and themes); editors always see it.

const routes = `module.exports = {
  register(ctx) {
    const r = ctx.createRouter();
    const run = (fn) => async (q, s) => { try { s.json({ result: await fn(q) }); } catch (e) { s.status(400).json({ error: e.message }); } };
    r.post('/restrict', run((q) => ctx.members.restrict(q.body.postId, q.body.levels)), { auth: 'user' });
    r.post('/restriction', run((q) => ctx.members.restriction(q.body.postId)), { auth: 'user' });
    r.post('/grant', run((q) => ctx.members.grant(q.body.userId, q.body.level)), { auth: 'user' });
    ctx.mountApiRouter('/', r);
  },
};`;

describe('plugin members: content restricted by level', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  let subId = '';
  let postId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookies[who] ?? '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const call = async (plugin: string, action: string, body: unknown) => {
    const res = await send('admin', 'POST', `/api/v1/${plugin}/${action}`, body);
    return { status: res.status, body: (await res.json()) as { result?: unknown; error?: string } };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email, password });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const install = async (slug: string, perms: string[]) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions: perms })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(`${routes}\n// ${slug}`));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.admin! }, body: form })).status).toBe(201);
    expect((await send('admin', 'POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: perms })).status).toBe(200);
  };
  /** What `who` reads of the post over REST: single and list views. */
  const restView = async (who: string) => {
    const one = (await (await send(who, 'GET', `/api/v1/content/post/${postId}`)).json()) as { data: { post: { contentBlocks: unknown[] } } };
    const list = (await (await send(who, 'GET', '/api/v1/content/post')).json()) as { data: { items: { id: string; contentBlocks: unknown[] }[] } };
    return { single: one.data.post.contentBlocks.length, list: list.data.items.find((i) => i.id === postId)!.contentBlocks.length };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-members-content-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Club', adminUsername: 'admin', adminEmail: 'a@p.test', adminPassword: 'Password123' });
    await login('admin', 'a@p.test', 'Password123');
    const made = await send('admin', 'POST', '/api/v1/users', { username: 'sub', email: 'sub@p.test', displayName: 'sub', password: 'Password123!', roleId: 'subscriber' });
    expect(made.status).toBe(201);
    await login('sub', 'sub@p.test', 'Password123!');
    subId = ((await (await send('sub', 'GET', '/api/v1/auth/me')).json()) as { data: { user?: { id: string }; id?: string } }).data.user?.id ?? '';
    const post = await send('admin', 'POST', '/api/v1/content/post', {
      title: 'Gold only',
      slug: 'gold-only',
      status: 'published',
      visibility: 'members',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Secret' }] }],
    });
    expect(post.status).toBe(201);
    postId = ((await post.json()) as { data: { post: { id: string } } }).data.post.id;
    await install('club', ['rest:register', 'members:read', 'members:grant']);
    await install('courses', ['rest:register', 'members:read', 'members:grant']);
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

  it('locks a restricted post for a signed-in user without the level (REST and theme)', async () => {
    expect(await restView('sub')).toEqual({ single: 1, list: 1 });
    expect((await call('club', 'restrict', { postId, levels: ['gold', 'platinum'] })).body.result).toEqual(['gold', 'platinum']);
    expect((await call('courses', 'restriction', { postId })).body.result).toEqual(['gold', 'platinum']);
    expect(await restView('sub')).toEqual({ single: 0, list: 0 });
    expect(await restView('')).toEqual({ single: 0, list: 0 });
    const theme = await getPost('post', 'gold-only', { cookie: cookies.sub });
    expect(theme?.locked).toBe(true);
    const listed = (await getPosts({ viewer: { cookie: cookies.sub } })).find((p) => p.slug === 'gold-only');
    expect(listed?.locked).toBe(true);
    // Editors and admins always see it.
    expect(await restView('admin')).toEqual({ single: 1, list: 1 });
    expect((await getPost('post', 'gold-only', { cookie: cookies.admin }))?.locked).toBe(false);
  });

  it('locks it on every other way to read a post too: AI tool, compatibility API, comments', async () => {
    for (const role of ['author', 'contributor']) {
      expect((await send('admin', 'POST', '/api/v1/users', { username: role, email: `${role}@p.test`, displayName: role, password: 'Password123!', roleId: role })).status).toBe(201);
      await login(role, `${role}@p.test`, 'Password123!');
      // Being allowed to write posts is not a membership.
      expect(await restView(role)).toEqual({ single: 0, list: 0 });
    }
    for (const who of ['sub', 'author', 'contributor']) {
      const tool = await send(who, 'POST', '/api/v1/ai/tools/get_post', { idOrSlug: 'gold-only' });
      expect(await tool.text()).not.toContain('Secret');
      const wp = await send(who, 'GET', '/wp-json/wp/v2/posts?context=edit&per_page=100');
      expect(await wp.text()).not.toContain('Secret');
      const comment = await send(who, 'POST', '/api/v1/comments', { postId, authorName: who, authorEmail: `${who}@p.test`, content: 'Hello there' });
      expect(comment.status).toBe(404);
    }
    expect(await (await send('admin', 'POST', '/api/v1/ai/tools/get_post', { idOrSlug: 'gold-only' })).text()).toContain('Secret');
    expect(await (await send('admin', 'GET', '/wp-json/wp/v2/posts?context=edit&per_page=100')).text()).toContain('Secret');
  });

  it('an author still reads and edits their own restricted post', async () => {
    const made = await send('author', 'POST', '/api/v1/content/post', { title: 'Mine', slug: 'mine', status: 'published', visibility: 'members', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'OwnText' }] }] });
    const mine = ((await made.json()) as { data: { post: { id: string } } }).data.post.id;
    expect((await call('club', 'restrict', { postId: mine, levels: ['gold'] })).status).toBe(200);
    expect(await (await send('author', 'GET', `/api/v1/content/post/${mine}`)).text()).toContain('OwnText');
    expect(await (await send('author', 'GET', '/wp-json/wp/v2/posts?context=edit')).text()).toContain('OwnText');
    expect(await (await send('sub', 'GET', `/api/v1/content/post/${mine}`)).text()).not.toContain('OwnText');
  });

  it('locks it in an HTML-template theme', async () => {
    const zip = new AdmZip();
    zip.addFile('plain/theme.json', Buffer.from(JSON.stringify({ slug: 'plain', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('plain/index.html', Buffer.from('<!doctype html><title>{{title}}</title><main>{{content}}</main>'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'plain.zip');
    expect((await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.admin! }, body: form })).status).toBe(201);
    expect((await send('admin', 'POST', '/api/v1/themes/plain/activate')).status).toBe(200);
    try {
      expect(await (await send('admin', 'GET', '/post/gold-only')).text()).toContain('Secret');
      const locked = await (await send('sub', 'GET', '/post/gold-only')).text();
      expect(locked).toContain('Gold only');
      expect(locked).not.toContain('Secret');
      expect(await (await send('', 'GET', '/post/gold-only')).text()).toContain('Sign in to read');
    } finally {
      await send('admin', 'POST', '/api/v1/themes/default/activate');
    }
  });

  it('unlocks it once the user holds one of the levels', async () => {
    expect((await call('club', 'grant', { userId: subId, level: 'platinum' })).status).toBe(200);
    expect(await restView('sub')).toEqual({ single: 1, list: 1 });
    expect((await getPost('post', 'gold-only', { cookie: cookies.sub }))?.locked).toBe(false);
  });

  it('only the restricting plugin can change it; [] removes it; bad input refused', async () => {
    expect((await call('courses', 'restrict', { postId, levels: [] })).body.error).toMatch(/restricted by plugin "club"/);
    await expect(restrictPost('club', 'no-such-post', ['gold'])).rejects.toThrow(/no post/);
    expect((await call('club', 'restrict', { postId, levels: ['Gold Plan'] })).body.error).toMatch(/level must be/);
    expect((await call('club', 'restrict', { postId, levels: 'gold' })).body.error).toMatch(/array/);
    expect((await call('club', 'restrict', { postId, levels: [] })).body.result).toEqual([]);
    expect((await call('courses', 'restriction', { postId })).body.result).toEqual([]);
  });
});
