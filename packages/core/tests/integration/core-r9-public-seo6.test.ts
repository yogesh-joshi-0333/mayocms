import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// Round 9 public/SEO: one canonical address per page, comments feeds, archive
// structured data, derived descriptions and a suspended author answering 404.
describe('round 9 public/SEO', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let postId = '';
  let pageId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const get = (path: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r9-seo-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R9 Site', adminUsername: 'admin', adminEmail: 'a@a.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@a.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const term = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news', description: 'All the news' });
    const termId = ((await term.json()) as { data: { term: { id: string } } }).data.term.id;
    const post = await send('POST', '/api/v1/content/post', {
      title: 'Hello R9',
      slug: 'hello-r9',
      status: 'published',
      termIds: [termId],
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'A derived description from the body of the post itself, written plainly.' }] }],
    });
    expect(post.status, await post.clone().text()).toBe(201);
    postId = ((await post.json()) as { data: { post: { id: string } } }).data.post.id;
    const page = await send('POST', '/api/v1/content/page', { title: 'About Us', slug: 'about-us', status: 'published', contentBlocks: [] });
    expect(page.status, await page.clone().text()).toBe(201);
    pageId = ((await page.json()) as { data: { post: { id: string } } }).data.post.id;
    const members = await send('POST', '/api/v1/content/post', { title: 'Secret Club', slug: 'secret-club', status: 'published', visibility: 'members', contentBlocks: [] });
    expect(members.status).toBe(201);
    const membersId = ((await members.json()) as { data: { post: { id: string } } }).data.post.id;

    // One approved comment on the public post, one still pending, one approved on the members post.
    const mkComment = async (onPost: string, content: string, approve: boolean, anonymous = false) => {
      const res = await fetch(`${baseUrl}/api/v1/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: anonymous ? '' : cookie },
        body: JSON.stringify({ postId: onPost, authorName: 'Ana Visitor', authorEmail: 'ana@visitor.test', content }),
      });
      expect(res.status, await res.clone().text()).toBe(201);
      const id = ((await res.json()) as { data: { id: string } }).data.id;
      if (approve) expect((await send('PATCH', `/api/v1/comments/${id}`, { status: 'approved' })).status).toBe(200);
      return id;
    };
    await mkComment(postId, 'Lovely post, thank you', true);
    await mkComment(postId, 'Pending words nobody should see', false, true);
    await mkComment(membersId, 'Members only words', true);
    publicRouteCache.invalidateAll();
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    publicRouteCache.invalidateAll();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('sends every duplicate address of a post or page to its one canonical address', async () => {
    for (const [from, to] of [
      ['/hello-r9', '/post/hello-r9'],
      ['/page/about-us', '/about-us'],
      ['/post/hello-r9/', '/post/hello-r9'],
      ['/category/news/?page=1', '/category/news'],
      ['/POST/HELLO-R9', '/post/hello-r9'],
      [`/?p=${postId}`, '/post/hello-r9'],
      [`/?page_id=${pageId}`, '/about-us'],
    ] as const) {
      const res = await get(from);
      expect(res.status, from).toBe(301);
      expect(res.headers.get('location'), from).toBe(to);
    }
    expect((await get('/post/hello-r9')).status).toBe(200);
    expect((await get('/about-us')).status).toBe(200);
  });

  it('serves comments feeds with approved public comments only, never an email', async () => {
    const site = await get('/comments/feed.xml');
    expect(site.status).toBe(200);
    const rss = await site.text();
    expect(rss).toContain('Lovely post, thank you');
    expect(rss).toContain('Ana Visitor');
    expect(rss).toMatch(/\/post\/hello-r9#comment-/);
    expect(rss).not.toContain('Pending words');
    expect(rss).not.toContain('Members only words');
    expect(rss).not.toContain('ana@visitor.test');

    const json = await (await get('/post/hello-r9/comments/feed.json')).json() as { items: Array<{ title: string; summary: string }> };
    expect(json.items).toHaveLength(1);
    expect(json.items[0]?.summary).toContain('Lovely post');
    expect((await get('/post/no-such-post/comments/feed.xml')).status).toBe(404);
    expect((await get('/comments/feed.atom')).status).toBe(200);
  });

  it('prints archive structured data, derived description, shortlink and comments feed in the head', async () => {
    const post = await (await get('/post/hello-r9')).text();
    expect(post).toContain('A derived description from the body of the post itself');
    expect(post).toMatch(/rel="shortlink" href="[^"]*\?p=/);
    expect(post).toContain('/post/hello-r9/comments/feed.xml');
    expect(post).toContain('max-image-preview:large');
    expect(post).toMatch(/id="comment-/);

    const archive = await (await get('/category/news')).text();
    expect(archive).toContain('"@type":"CollectionPage"');
    expect(archive).toContain('"@type":"ItemList"');
    expect(archive).toContain('Hello R9');

    const author = await (await get('/author/admin')).text();
    expect(author).toContain('"@type":"ProfilePage"');
    expect(author).toContain('property="og:type" content="profile"');
    expect(author).not.toContain('a@a.test');
  });

  it('answers 404 for a suspended author archive and keeps the sitemap clean', async () => {
    const created = await send('POST', '/api/v1/users', { username: 'gone', email: 'gone@a.test', displayName: 'Gone Person', password: 'Password123!', roleId: 'author' });
    expect(created.status, await created.clone().text()).toBe(201);
    const goneId = ((await created.json()) as { data: { user: { id: string } } }).data.user.id;
    expect((await send('PATCH', `/api/v1/users/${goneId}`, { status: 'suspended' })).status).toBe(200);
    publicRouteCache.invalidateAll();
    expect((await get('/author/gone')).status).toBe(404);

    const sitemap = await (await get('/sitemap.xml')).text();
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(new Set(locs).size).toBe(locs.length);
    for (const m of sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)) {
      expect(Number.isNaN(Date.parse(m[1]!)), m[1]).toBe(false);
      expect(m[1]).toContain('T');
    }
    expect(sitemap).not.toContain('/author/gone');
  });
});
