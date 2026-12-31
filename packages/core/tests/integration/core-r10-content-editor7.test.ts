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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

describe('core round 10: WP list filters, taxonomies/search/comments, review email', () => {
  let dir: string; let server: Server; let base = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  let cookie = ''; let cookie2 = ''; let adminId = ''; let editor2Id = ''; let adminWpId = 0;
  const mails: MailMessage[] = [];
  const db = () => getDatabase(process.env.DATABASE_PATH).db;
  const send = async (method: string, path: string, body?: unknown, ck = cookie) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(ck ? { Cookie: ck } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json, headers: res.headers };
  };
  const get = (path: string, ck = '') => send('GET', path, undefined, ck);
  const login = async (email: string) => {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ email, password: 'SuperSecret123!' }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const makePost = async (slug: string, title: string, extra: Record<string, unknown> = {}, ck = cookie) => {
    const r = await send('POST', '/api/v1/content/post', {
      title, slug, status: 'published',
      contentBlocks: [{ type: 'paragraph', attrs: { text: `body of ${slug}` } }], ...extra,
    }, ck);
    expect(r.status).toBe(201);
    return r.json.data.post as Json;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r10-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => { mails.push(m); return { sent: true }; });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const setup = await send('POST', '/api/v1/setup/install', {
      siteTitle: 'R10', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
    }, '');
    expect([200, 201]).toContain(setup.status);
    cookie = await login('admin@example.com');
    adminId = (await send('GET', '/api/v1/auth/me')).json.data.user.id;
    const { users } = schemaFor(db());
    const admin = await execGet(db().select().from(users));
    adminWpId = admin.wpId;
    editor2Id = randomUUID();
    await execRun(db().insert(users).values({ ...admin, id: editor2Id, username: 'editor2', email: 'editor2@example.com', displayName: 'Editor Two', wpId: null }));
    cookie2 = await login('editor2@example.com');
  });

  afterAll(() => {
    setMailTransport(null);
    server?.close(); closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('WP post list honours slug/search/author/sticky/category/include/exclude/date filters', async () => {
    const cat = (await send('POST', '/wp-json/wp/v2/categories', { name: 'Guides', slug: 'guides' })).json;
    const a = await makePost('alpha-guide', 'Alpha Guide', { isSticky: true });
    await makePost('beta-notes', 'Beta Notes');
    await makePost('gamma-guide', 'Gamma Guide', {}, cookie2);
    const upd = await send('POST', `/wp-json/wp/v2/posts/${(await get('/wp-json/wp/v2/posts?slug=alpha-guide')).json[0]?.id}`, { categories: [cat.id] });
    expect(upd.status).toBe(200);

    const slugs = async (q: string) => ((await get(`/wp-json/wp/v2/posts?${q}`)).json as Json[]).map((p) => p.slug).sort();
    expect(await slugs('slug=beta-notes')).toEqual(['beta-notes']);
    expect(await slugs('search=Guide')).toEqual(['alpha-guide', 'gamma-guide']);
    expect(await slugs('sticky=true')).toEqual(['alpha-guide']);
    expect(await slugs('sticky=false')).toEqual(expect.arrayContaining(['beta-notes', 'gamma-guide']));
    expect(await slugs('sticky=false')).not.toContain('alpha-guide');
    expect(await slugs(`categories=${cat.id}`)).toEqual(['alpha-guide']);
    expect(await slugs(`categories_exclude=${cat.id}`)).not.toContain('alpha-guide');
    expect(await slugs(`author=${adminWpId}`)).toEqual(expect.arrayContaining(['alpha-guide', 'beta-notes']));
    expect(await slugs(`author=${adminWpId}`)).not.toContain('gamma-guide');
    const alphaWp = (await get('/wp-json/wp/v2/posts?slug=alpha-guide')).json[0].id;
    expect(await slugs(`include=${alphaWp}`)).toEqual(['alpha-guide']);
    expect(await slugs(`exclude=${alphaWp}`)).not.toContain('alpha-guide');
    expect(await slugs('after=2999-01-01T00:00:00')).toEqual([]);
    expect((await slugs('before=2999-01-01T00:00:00')).length).toBeGreaterThanOrEqual(3);
    expect((await get('/wp-json/wp/v2/posts?sticky=maybe')).status).toBe(400);
    expect((await get('/wp-json/wp/v2/posts?after=not-a-date')).status).toBe(400);
    expect((await get('/wp-json/wp/v2/posts?categories=abc')).status).toBe(400);
    void a;
  });

  it('WP term list honours hide_empty/include/exclude/slug/parent and _fields', async () => {
    const parent = (await send('POST', '/wp-json/wp/v2/categories', { name: 'Parent Cat', slug: 'parent-cat' })).json;
    const child = (await send('POST', '/wp-json/wp/v2/categories', { name: 'Child Cat', slug: 'child-cat', parent: parent.id })).json;
    const empty = (await send('POST', '/wp-json/wp/v2/categories', { name: 'Empty Cat', slug: 'empty-cat' })).json;
    const names = async (q: string) => ((await get(`/wp-json/wp/v2/categories?per_page=100&${q}`)).json as Json[]).map((t) => t.slug).sort();
    expect(await names('hide_empty=true')).toContain('guides');
    expect(await names('hide_empty=true')).not.toContain('empty-cat');
    expect(await names('hide_empty=false')).toContain('empty-cat');
    expect(await names(`include=${child.id},${empty.id}`)).toEqual(['child-cat', 'empty-cat']);
    expect(await names(`exclude=${empty.id}`)).not.toContain('empty-cat');
    expect(await names('slug=child-cat')).toEqual(['child-cat']);
    expect(await names(`parent=${parent.id}`)).toEqual(['child-cat']);
    expect(await names('parent=0')).not.toContain('child-cat');
    const fields = (await get('/wp-json/wp/v2/categories?slug=child-cat&_fields=id,slug')).json;
    expect(fields).toEqual([{ id: child.id, slug: 'child-cat' }]);
    expect((await get('/wp-json/wp/v2/categories?hide_empty=maybe')).status).toBe(400);
  });

  it('WP media list honours search/orderby/paging/media_type/include and _fields', async () => {
    const { mediaAssets } = schemaFor(db());
    const seed = async (fileName: string, originalName: string, mimeType: string, altText: string, createdAt: string) => {
      const id = randomUUID();
      await execRun(db().insert(mediaAssets).values({
        id, fileName, originalName, mimeType, fileSize: 10, variantsJson: '{}', altText, uploadedBy: adminId, createdAt,
      }));
      return (await execGet(db().select().from(mediaAssets).where((await import('drizzle-orm')).eq(mediaAssets.id, id))))!;
    };
    const img = await seed('r10-cat.webp', 'cat photo.png', 'image/webp', 'a cat', '2026-01-02T00:00:00.000Z');
    await seed('r10-dog.webp', 'dog photo.png', 'image/webp', 'a dog', '2026-01-03T00:00:00.000Z');
    await seed('r10-clip.mp4', 'clip.mp4', 'video/mp4', '', '2026-01-04T00:00:00.000Z');
    // A published post shows the cat picture, so a visitor may list it.
    await makePost('cat-post', 'Cat Post', { featuredImageId: img.id });

    const mine = async (q: string, ck = cookie) => (await get(`/wp-json/wp/v2/media?${q}`, ck)).json as Json[];
    expect((await mine('search=cat')).map((m) => m.slug)).toEqual(['r10-cat.webp']);
    expect((await mine('media_type=video')).map((m) => m.slug)).toEqual(['r10-clip.mp4']);
    expect((await mine('mime_type=image/webp&orderby=title&order=asc')).map((m) => m.slug))
      .toEqual(['r10-cat.webp', 'r10-dog.webp']);
    expect((await mine('orderby=date&order=asc&per_page=2&page=1')).map((m) => m.slug))
      .toEqual(['r10-cat.webp', 'r10-dog.webp']);
    const page2 = await get('/wp-json/wp/v2/media?orderby=date&order=asc&per_page=2&page=2', cookie);
    expect((page2.json as Json[]).map((m) => m.slug)).toEqual(['r10-clip.mp4']);
    expect(page2.headers.get('x-wp-total')).toBe('3');
    expect(page2.headers.get('x-wp-totalpages')).toBe('2');
    expect((await mine(`include=${img.wpId}`)).map((m) => m.slug)).toEqual(['r10-cat.webp']);
    expect((await mine('search=cat&_fields=id,slug'))).toEqual([{ id: img.wpId, slug: 'r10-cat.webp' }]);
    expect((await get('/wp-json/wp/v2/media?orderby=bogus', cookie)).status).toBe(400);
    expect((await get('/wp-json/wp/v2/media?media_type=bogus', cookie)).status).toBe(400);
    // Visitor still only sees files a public published post shows.
    expect((await mine('per_page=100', '')).map((m) => m.slug)).toEqual(['r10-cat.webp']);
  });

  it('WP taxonomies, single type/status/user and search endpoints answer', async () => {
    const tax = await get('/wp-json/wp/v2/taxonomies');
    expect(tax.status).toBe(200);
    expect(tax.json.category).toMatchObject({ slug: 'category', rest_base: 'categories', hierarchical: true });
    expect(tax.json.post_tag).toMatchObject({ slug: 'post_tag', rest_base: 'tags', hierarchical: false });
    expect((await get('/wp-json/wp/v2/taxonomies/category')).json.slug).toBe('category');
    expect((await get('/wp-json/wp/v2/taxonomies/nope')).status).toBe(404);
    expect((await get('/wp-json/wp/v2/types/post')).json).toMatchObject({ slug: 'post', rest_base: 'posts' });
    expect((await get('/wp-json/wp/v2/types/nope')).status).toBe(404);
    expect((await get('/wp-json/wp/v2/statuses/publish')).json).toMatchObject({ slug: 'publish', public: true });
    expect((await get('/wp-json/wp/v2/statuses/nope')).status).toBe(404);
    const user = await get(`/wp-json/wp/v2/users/${adminWpId}`);
    expect(user.status).toBe(200);
    expect(user.json.name).toBeTruthy();
    expect(user.json.email).toBeUndefined();
    expect((await get('/wp-json/wp/v2/users/999999')).status).toBe(404);
    const found = await get('/wp-json/wp/v2/search?search=Guide&per_page=10');
    expect(found.status).toBe(200);
    expect((found.json as Json[]).map((r) => r.title).sort()).toEqual(['Alpha Guide', 'Gamma Guide']);
    expect(found.json[0]).toMatchObject({ type: 'post', subtype: 'post' });
    expect(found.headers.get('x-wp-total')).toBe('2');
    expect((await get('/wp-json/wp/v2/search?type=bogus')).status).toBe(400);
    const idx = (await get('/wp-json')).json;
    expect(idx.routes['/wp/v2/taxonomies']).toBeDefined();
    expect(idx.routes['/wp/v2/search']).toBeDefined();
    expect(idx.routes['/wp/v2/comments']).toBeDefined();
  });

  it('WP comments list shows approved only to visitors, moderators see held ones', async () => {
    const post = await makePost('commented-post', 'Commented Post');
    const { comments } = schemaFor(db());
    const seedComment = async (content: string, status: string, email = 'reader@example.com') => {
      const id = randomUUID();
      await execRun(db().insert(comments).values({
        id, postId: post.id, authorName: 'Reader', authorEmail: email, content,
        status: status as 'approved', createdAt: new Date().toISOString(),
      }));
      return id;
    };
    const okId = await seedComment('Nice work', 'approved');
    await seedComment('Waiting one', 'pending');
    await seedComment('Spammy one', 'spam');

    const postWp = (await get('/wp-json/wp/v2/posts?slug=commented-post')).json[0].id;
    const pub = await get(`/wp-json/wp/v2/comments?post=${postWp}`);
    expect(pub.status).toBe(200);
    expect((pub.json as Json[]).map((c) => c.content.rendered)).toEqual(['<p>Nice work</p>']);
    expect(pub.json[0].author_email).toBeUndefined();
    expect(pub.json[0].post).toBe(postWp);
    expect((await get(`/wp-json/wp/v2/comments/${okId}`)).status).toBe(200);
    expect((await get('/wp-json/wp/v2/comments?status=hold')).json).toEqual([]);
    const held = await get('/wp-json/wp/v2/comments?status=hold', cookie);
    expect((held.json as Json[]).map((c) => c.status)).toEqual(['hold']);
    expect(held.json[0].author_email).toBe('reader@example.com');
    const searched = await get('/wp-json/wp/v2/comments?search=Nice');
    expect(searched.json).toHaveLength(1);
    expect((await get('/wp-json/wp/v2/comments?status=bogus', cookie)).status).toBe(400);
  });

  it('a review comment emails the post author and assignee, not the writer', async () => {
    const post = await makePost('reviewed-post', 'Reviewed Post');
    await send('PUT', `/api/v1/content/post/${post.id}/assignment`, { assigneeId: editor2Id });
    // The assignment itself emails editor2 in the background; let that mail
    // land before counting, or on a slower database (MariaDB/PostgreSQL) it
    // arrives during the review comment and looks like review mail to the writer.
    for (let i = 0; i < 100 && !mails.some((m) => m.subject.startsWith('Assigned to you:')); i++) {
      await new Promise((res) => setTimeout(res, 20));
    }
    expect(mails.some((m) => m.subject.startsWith('Assigned to you:') && m.to === 'editor2@example.com')).toBe(true);
    const before = mails.length;
    const r = await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'Please tighten the intro.' }, cookie2);
    expect(r.status).toBe(201);
    expect(r.json.data.notification).toBe('queued');
    for (let i = 0; i < 100 && mails.length < before + 1; i++) await new Promise((res) => setTimeout(res, 20));
    const sent = mails.slice(before);
    // Author is admin; assignee is the writer (editor2), so only the author is emailed.
    expect(sent.map((m) => m.to)).toEqual(['admin@example.com']);
    expect(sent[0]!.subject).toContain('Reviewed Post');
    expect(sent[0]!.text).toContain('Please tighten the intro.');

    // Self-comment on own post with no other assignee: nobody emailed.
    await send('DELETE', `/api/v1/content/post/${post.id}/assignment`);
    const before2 = mails.length;
    const self = await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'Note to self.' });
    expect(self.json.data.notification).toBe('skipped-self');
    await new Promise((res) => setTimeout(res, 150));
    expect(mails.length).toBe(before2);
  });
});
