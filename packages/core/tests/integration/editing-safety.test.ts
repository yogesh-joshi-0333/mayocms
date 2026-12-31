import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('editing and managing never loses work', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email: who, password: 'SuperSecret123!' });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-editing-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Hard', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
    await login('owner');
    await send('owner', 'POST', '/api/v1/users', { username: 'manager', email: 'manager@h.test', displayName: 'M', password: 'SuperSecret123!', roleId: 'admin' });
    await login('manager');
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  type Post = { id: string; updatedAt: string; title: string; status: string; publishedAt: string | null; excerpt: string | null; seoTitle: string | null; contentBlocks: unknown[] };
  const text = (t: string) => [{ type: 'paragraph', content: [{ type: 'text', text: t }] }];
  const create = async (body: Record<string, unknown>, who = 'owner') => {
    const res = await send(who, 'POST', '/api/v1/content/post', { contentBlocks: text('Body'), ...body });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: Post } }).data.post;
  };
  const read = async (id: string, query = '', who = 'owner') => {
    const res = await send(who, 'GET', `/api/v1/content/post/${id}${query}`);
    return { status: res.status, post: ((await res.json()) as { data?: { post: Post } }).data?.post };
  };
  const patch = async (id: string, body: unknown) => {
    const res = await send('owner', 'PATCH', `/api/v1/content/post/${id}`, body);
    return { status: res.status, body: (await res.json()) as { data?: { post: Post }; error?: { code: string } } };
  };

  it('gives editors the stored text, not what plugins made of it', async () => {
    const post = await create({ title: 'Plugin output', slug: 'plugin-output', status: 'published' });
    pluginEngine.filters.on('the_content', () => '<p>from a plugin</p>', 10, 'probe');
    try {
      expect(JSON.stringify((await read(post.id)).post!.contentBlocks)).toContain('from a plugin');
      expect((await read(post.id, '?context=edit')).post!.contentBlocks).toEqual(text('Body'));
      expect((await read(post.id, '?context=edit', '')).status).toBe(403);
    } finally {
      pluginEngine.removeAllForPlugin('probe');
    }
  });

  it('refuses a save based on an older version, and accepts one on the current version', async () => {
    const post = await create({ title: 'Shared', slug: 'shared', status: 'draft' });
    await new Promise((r) => setTimeout(r, 5));
    const published = await patch(post.id, { title: 'By B', status: 'published', baseUpdatedAt: post.updatedAt });
    expect(published.status).toBe(200);
    const stale = await patch(post.id, { title: 'By A', baseUpdatedAt: post.updatedAt });
    expect(stale).toMatchObject({ status: 409, body: { error: { code: 'POST_CONFLICT' } } });
    expect((await read(post.id)).post).toMatchObject({ title: 'By B', status: 'published' });
    expect((await patch(post.id, { title: 'Again', baseUpdatedAt: published.body.data!.post.updatedAt })).status).toBe(200);
    expect((await patch(post.id, { title: 'No version sent' })).status).toBe(200); // scripts keep working
  });

  it('lets only one of two saves made at the same moment on the same version through', async () => {
    const post = await create({ title: 'Race', slug: 'race', status: 'draft' });
    await new Promise((r) => setTimeout(r, 5));
    const results = await Promise.all([
      patch(post.id, { title: 'Race A', baseUpdatedAt: post.updatedAt }),
      patch(post.id, { title: 'Race B', baseUpdatedAt: post.updatedAt }),
      patch(post.id, { title: 'Race C', baseUpdatedAt: post.updatedAt }),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
  });

  it('clears texts, explains a taken address and needs a real date to schedule', async () => {
    const post = await create({ title: 'Fields', slug: 'fields', status: 'draft', excerpt: 'Old', seoTitle: 'Old' });
    expect((await patch(post.id, { excerpt: null, seoTitle: null })).status).toBe(200);
    expect((await read(post.id)).post).toMatchObject({ excerpt: null, seoTitle: null });
    expect(await patch(post.id, { slug: 'shared' })).toMatchObject({ status: 409, body: { error: { code: 'POST_SLUG_EXISTS' } } });
    expect((await patch(post.id, { slug: 'fields' })).status).toBe(200);
    expect((await patch(post.id, { status: 'scheduled' })).status).toBe(400);
    expect((await patch(post.id, { status: 'scheduled', publishedAt: 'soon' })).status).toBe(400);
    expect((await patch(post.id, { status: 'scheduled', publishedAt: '2099-01-01T10:00:00+05:30' })).status).toBe(200);
    expect((await read(post.id)).post!.publishedAt).toBe('2099-01-01T04:30:00.000Z');
    expect((await send('owner', 'POST', '/api/v1/content/post', { title: 'No date', status: 'scheduled' })).status).toBe(400);
    expect((await send('owner', 'POST', '/wp-json/wp/v2/posts', { title: 'No date', status: 'future' })).status).toBe(400);
    expect((await send('owner', 'POST', '/api/v1/ai/tools/create_post', { title: 'No date', status: 'scheduled' })).status).toBe(400);
  });

  it('WordPress API create and update keep post and categories together', async () => {
    const made = await send('owner', 'POST', '/wp-json/wp/v2/posts', { title: 'Wp tx', status: 'draft', categories: [] });
    expect(made.status).toBe(201);
    const id = ((await made.json()) as { id: string | number }).id;
    const upd = await send('owner', 'POST', `/wp-json/wp/v2/posts/${id}`, { title: 'Wp tx 2', categories: [], tags: [] });
    expect(upd.status).toBe(200);
    expect(((await upd.json()) as { title: { raw?: string; rendered: string } }).title.rendered).toContain('Wp tx 2');
  });

  it('keeps at least one active super-admin', async () => {
    const list = (await (await send('owner', 'GET', '/api/v1/users')).json()) as { data: { items: Array<{ id: string; username: string }> } };
    const owner = list.data.items.find((u) => u.username === 'owner')!.id;
    // The owner is the only super-admin and cannot demote or suspend
    // themselves either: the stricter self-change guard answers first
    // (400 CANNOT_CHANGE_SELF); LAST_SUPER_ADMIN still guards other callers.
    for (const body of [{ roleId: 'editor' }, { status: 'suspended' }]) {
      const res = await send('owner', 'PATCH', `/api/v1/users/${owner}`, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('CANNOT_CHANGE_SELF');
    }
    expect((await send('owner', 'PATCH', `/api/v1/users/${owner}`, { displayName: 'Boss' })).status).toBe(200);
  });

  it('hands over the content of a deleted user', async () => {
    const mk = async (username: string) =>
      ((await (await send('owner', 'POST', '/api/v1/users', { username, email: `${username}@h.test`, displayName: username, password: 'SuperSecret123!', roleId: 'author' })).json()) as { data: { user: { id: string } } }).data.user.id;
    const leaving = await mk('leaving');
    const staying = await mk('staying');
    await login('leaving');
    const post = await create({ title: 'Legacy', slug: 'legacy', status: 'published' }, 'leaving');
    const refused = await send('owner', 'DELETE', `/api/v1/users/${leaving}`);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string; details: { posts: number } } }).error).toMatchObject({ code: 'USER_HAS_CONTENT', details: { posts: 1 } });
    // Reassigning to the user being deleted is an invalid target (400).
    expect((await send('owner', 'DELETE', `/api/v1/users/${leaving}?reassignTo=${leaving}`)).status).toBe(400);
    expect((await send('owner', 'DELETE', `/api/v1/users/${leaving}?reassignTo=${staying}`)).status).toBe(200);
    expect(((await read(post.id)).post as unknown as { author: { id: string } }).author.id).toBe(staying);
    expect((await send('owner', 'DELETE', `/api/v1/users/${await mk('empty')}`)).status).toBe(200);
  });

  it('keeps the installed theme and plugin when an update is refused', async () => {
    const upload = async (kind: 'themes' | 'plugins', files: Record<string, string>) => {
      const zip = new AdmZip();
      for (const [name, body] of Object.entries(files)) zip.addFile(name, Buffer.from(body));
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'p.zip');
      return (await fetch(`${baseUrl}/api/v1/${kind}/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.owner! }, body: form })).status;
    };
    const theme = (version: string) => JSON.stringify({ slug: 'solid', name: 'Solid', version, type: 'template' });
    expect(await upload('themes', { 'theme.json': theme('1.0.0'), 'index.html': '<main>{{content}}</main>' })).toBe(201);
    expect(await upload('themes', { 'theme.json': theme('1.1.0') })).toBe(400); // no index.html
    const themeDir = join(siteDir, 'themes', 'solid');
    expect(existsSync(join(themeDir, 'index.html'))).toBe(true);
    expect(readFileSync(join(themeDir, 'theme.json'), 'utf8')).toContain('1.0.0');

    const plugin = (version: string, entry: string) => JSON.stringify({ slug: 'keeper', name: 'Keeper', version, entry, permissions: [] });
    expect(await upload('plugins', { 'plugin.json': plugin('1.0.0', 'index.cjs'), 'index.cjs': 'module.exports = { register() {} };' })).toBe(201);
    expect(await upload('plugins', { 'plugin.json': plugin('1.1.0', 'index.mjs'), 'index.mjs': 'export default {}' })).toBe(400);
    expect(existsSync(join(siteDir, 'plugins', 'keeper', 'index.cjs'))).toBe(true);
  });
});
