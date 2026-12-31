import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

describe('core r13 content/editor10: review edit/replies, menu meta/auto-add, WP media list', () => {
  let dir: string; let server: Server; let base = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  let cookie = ''; let cookie2 = '';
  const db = () => getDatabase(process.env.DATABASE_PATH).db;

  const send = async (method: string, path: string, body?: unknown, ck = cookie) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(ck ? { Cookie: ck } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json, headers: res.headers };
  };
  const login = async (email: string) => {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ email, password: 'SuperSecret123!' }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r13ce-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const setup = await send('POST', '/api/v1/setup/install', {
      siteTitle: 'R13', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    }, '');
    expect([200, 201]).toContain(setup.status);
    cookie = await login('admin@example.com');
    const { users } = schemaFor(db());
    const admin = await execGet(db().select().from(users));
    await execRun(db().insert(users).values({ ...admin, id: randomUUID(), username: 'editor2', email: 'editor2@example.com', displayName: 'Editor Two', wpId: null }));
    cookie2 = await login('editor2@example.com');
  });

  afterAll(() => {
    server?.close(); closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('review comments: replies thread one level, only the author edits the words', async () => {
    const post = (await send('POST', '/api/v1/content/post', { title: 'Draft post', slug: 'r13-draft', status: 'draft' })).json.data.post;
    const c1 = await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'Intro is too long.' });
    expect(c1.status).toBe(201);
    expect(c1.json.data.comment.parentId).toBeNull();

    const reply = await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'Agreed, trimming.', parentId: c1.json.data.comment.id }, cookie2);
    expect(reply.status).toBe(201);
    expect(reply.json.data.comment.parentId).toBe(c1.json.data.comment.id);

    // One level only, and the parent must exist on this post.
    expect((await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'nested', parentId: reply.json.data.comment.id })).status).toBe(400);
    expect((await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'orphan', parentId: 'nope' })).status).toBe(400);

    // Author edits own words; editedAt is stamped. Another editor cannot.
    const edited = await send('PATCH', `/api/v1/content/post/${post.id}/review-comments/${c1.json.data.comment.id}`, { body: 'Intro is far too long.' });
    expect(edited.status).toBe(200);
    expect(edited.json.data.comment.body).toBe('Intro is far too long.');
    expect(edited.json.data.comment.editedAt).toBeTruthy();
    expect((await send('PATCH', `/api/v1/content/post/${post.id}/review-comments/${c1.json.data.comment.id}`, { body: 'rewritten' }, cookie2)).status).toBe(403);
    // Resolving someone else's comment still works, and body+resolved together.
    const both = await send('PATCH', `/api/v1/content/post/${post.id}/review-comments/${reply.json.data.comment.id}`, { body: 'Trimmed now.', resolved: true }, cookie2);
    expect(both.status).toBe(200);
    expect(both.json.data.comment).toMatchObject({ body: 'Trimmed now.', resolved: true });
    expect((await send('PATCH', `/api/v1/content/post/${post.id}/review-comments/${c1.json.data.comment.id}`, {})).status).toBe(400);
    expect((await send('PATCH', `/api/v1/content/post/${post.id}/review-comments/nope`, { body: 'x' })).status).toBe(404);

    const list = (await send('GET', `/api/v1/content/post/${post.id}/review-comments`)).json.data.items;
    expect(list).toHaveLength(2);
    expect(list[1].parentId).toBe(list[0].id);
  });

  it('menus keep a description and auto-add new top-level published pages', async () => {
    const created = await send('POST', '/api/v1/menus', {
      name: 'Auto', location: 'none', items: [], description: 'Footer links', autoAdd: true,
    });
    expect(created.status).toBe(201);
    expect(created.json.data).toMatchObject({ description: 'Footer links', autoAdd: true });
    const menuId = created.json.data.id;

    const listed = (await send('GET', '/api/v1/menus')).json.data.items.find((m: Json) => m.id === menuId);
    expect(listed).toMatchObject({ description: 'Footer links', autoAdd: true });
    expect((await send('POST', '/api/v1/menus', { name: 'Bad', location: 'none', items: [], description: 'x'.repeat(501) })).status).toBe(400);

    // A page published after the menu opted in joins it; drafts, child
    // pages, posts and already-present pages do not duplicate.
    const page = (await send('POST', '/api/v1/content/page', { title: 'Pricing', slug: 'r13-pricing', status: 'published' })).json.data.post;
    await send('POST', '/api/v1/content/page', { title: 'Secret draft', slug: 'r13-secret', status: 'draft' });
    await send('POST', '/api/v1/content/page', { title: 'Child', slug: 'r13-child', status: 'published', parentId: page.id });
    await send('POST', '/api/v1/content/post', { title: 'News', slug: 'r13-news', status: 'published' });
    let menu = (await send('GET', '/api/v1/menus')).json.data.items.find((m: Json) => m.id === menuId);
    expect(menu.items).toEqual([expect.objectContaining({ label: 'Pricing', type: 'page', refId: page.id, parentId: null })]);

    // Draft -> published transition also auto-adds, once.
    const draft = (await send('POST', '/api/v1/content/page', { title: 'About', slug: 'r13-about', status: 'draft' })).json.data.post;
    await send('PATCH', `/api/v1/content/page/${draft.id}`, { status: 'published' });
    await send('PATCH', `/api/v1/content/page/${draft.id}`, { title: 'About us' });
    menu = (await send('GET', '/api/v1/menus')).json.data.items.find((m: Json) => m.id === menuId);
    expect(menu.items.filter((i: Json) => i.refId === draft.id)).toHaveLength(1);
    expect(menu.items).toHaveLength(2);

    // Turning auto-add off in an update sticks; description clears.
    const put = await send('PUT', `/api/v1/menus/${menuId}`, { name: 'Auto', location: 'none', items: menu.items, description: '', autoAdd: false });
    expect(put.json.data).toMatchObject({ description: '', autoAdd: false });
    await send('POST', '/api/v1/content/page', { title: 'Later', slug: 'r13-later', status: 'published' });
    menu = (await send('GET', '/api/v1/menus')).json.data.items.find((m: Json) => m.id === menuId);
    expect(menu.items).toHaveLength(2);
  });

  it('WP media list honours search, orderby/order, paging and media_type', async () => {
    const { mediaAssets, users } = schemaFor(db());
    const admin = await execGet(db().select({ id: users.id }).from(users));
    const seed = async (name: string, mime: string, alt: string, createdAt: string) => {
      await execRun(db().insert(mediaAssets).values({
        id: randomUUID(), fileName: name, originalName: name, mimeType: mime,
        fileSize: 10, variantsJson: '{}', altText: alt, uploadedBy: admin!.id, createdAt,
      }));
    };
    await seed('cat-photo.webp', 'image/webp', 'A cat', '2026-01-01T00:00:00.000Z');
    await seed('dog-photo.webp', 'image/webp', 'A dog', '2026-01-03T00:00:00.000Z');
    await seed('cat-video.mp4', 'video/mp4', 'Cat clip', '2026-01-02T00:00:00.000Z');

    const wp = async (qs: string) => {
      const res = await fetch(`${base}/wp-json/wp/v2/media?${qs}`, { headers: { Cookie: cookie } });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Json, headers: res.headers };
    };

    const searched = await wp('search=cat');
    expect(searched.status).toBe(200);
    expect(searched.json.map((m: Json) => m.slug).sort()).toEqual(['cat-photo.webp', 'cat-video.mp4']);
    expect(searched.headers.get('x-wp-total')).toBe('2');

    const byTitle = await wp('orderby=title&order=asc');
    expect(byTitle.json.map((m: Json) => m.slug)).toEqual(['cat-photo.webp', 'cat-video.mp4', 'dog-photo.webp']);
    const oldest = await wp('orderby=date&order=asc&per_page=2&page=2');
    expect(oldest.json.map((m: Json) => m.slug)).toEqual(['dog-photo.webp']);
    expect(oldest.headers.get('x-wp-total')).toBe('3');
    expect(oldest.headers.get('x-wp-totalpages')).toBe('2');

    const videos = await wp('media_type=video');
    expect(videos.json.map((m: Json) => m.slug)).toEqual(['cat-video.mp4']);
    expect((await wp('orderby=nonsense')).status).toBe(400);
    expect((await wp('media_type=nonsense')).status).toBe(400);

    // Public callers still only see files a published post shows, filtered.
    const pub = await fetch(`${base}/wp-json/wp/v2/media?search=cat`);
    expect(pub.status).toBe(200);
    expect(await pub.json()).toEqual([]);
  });
});
