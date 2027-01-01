import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getPosts, resolveRoute } from '../../src/server/theme-api.js';
import { getHomeFeedPage, getHomeFeedPosts } from '../../src/server/services/content/public-content-service.js';

// A category with thousands of posts must not be loaded and printed in one page.
describe('archive paging', () => {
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-paging-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'A', adminUsername: 'admin', adminEmail: 'a@a.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@a.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const term = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' });
    const termId = ((await term.json()) as { data: { term: { id: string } } }).data.term.id;
    for (let n = 1; n <= 55; n++) {
      const res = await send('POST', '/api/v1/content/post', { title: `Item ${n}`, slug: `item-${n}`, status: 'published', contentBlocks: [], termIds: [termId] });
      expect(res.status, await res.clone().text()).toBe(201);
    }
    const saved = await send('PATCH', '/api/v1/settings', { postsPerPage: 50 });
    expect(saved.status, await saved.clone().text()).toBe(200);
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

  it('shows 50 posts a page with links between the pages', async () => {
    const first = await resolveRoute(new URL('http://x/category/news'));
    expect(first.posts).toHaveLength(50);
    expect(first).toMatchObject({ page: 1, hasNextPage: true });
    const second = await resolveRoute(new URL('http://x/category/news?page=2'));
    expect(second.posts).toHaveLength(5);
    expect(second).toMatchObject({ page: 2, hasNextPage: false });
    expect(new Set([...first.posts!, ...second.posts!].map((p) => p.id)).size).toBe(55);

    const html = await (await fetch(`${baseUrl}/category/news`)).text();
    expect(html).toContain('href="?page=2"');
    const older = await (await fetch(`${baseUrl}/category/news?page=2`)).text();
    // The first page has one address, without a page number.
    expect(older).toContain('<a href="/category/news" rel="prev"');
    expect(older).not.toContain('href="?page=1"');
    expect(older).not.toContain('href="?page=3"');
  });

  it('a page past the end is not found, and each page of a list has its own title', async () => {
    for (const path of ['/category/news', '/post', '/author/admin', `/${new Date().getUTCFullYear()}`, '/']) {
      expect((await fetch(`${baseUrl}${path}?page=99`)).status, path).toBe(404);
      const two = await fetch(`${baseUrl}${path}?page=2`);
      expect(two.status, path).toBe(200);
      expect(await two.text(), path).toMatch(/<title>[^<]* – Page 2( \| [^<]+)?<\/title>/);
    }
    expect(await (await fetch(`${baseUrl}/category/news`)).text()).not.toMatch(/<title>[^<]*Page/);
  });

  it('an empty category or tag says so with its own name', async () => {
    await send('POST', '/api/v1/taxonomies/category/terms', { name: 'Cakes', slug: 'cakes' });
    await send('POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Bread', slug: 'bread' });
    expect(await (await fetch(`${baseUrl}/category/cakes`)).text()).toContain('No posts in Cakes yet.');
    expect(await (await fetch(`${baseUrl}/tag/bread`)).text()).toContain('No posts with the tag Bread yet.');
  });

  it('getPosts for a term keeps its limit and offset', async () => {
    const posts = await getPosts({ term: { taxonomy: 'category', slug: 'news' }, limit: 10, offset: 50 });
    expect(posts).toHaveLength(5);
  });

  // Scan B8: Settings → Reading → "Posts per page" was saved but never used.
  it('follows the Posts per page setting on the home feed and archives', async () => {
    try {
      expect((await send('PATCH', '/api/v1/settings', { postsPerPage: 7 })).status).toBe(200);
      const category = await resolveRoute(new URL('http://x/category/news?page=2'));
      expect(category.posts).toHaveLength(7);
      expect(category).toMatchObject({ page: 2, hasNextPage: true });
      const archive = await resolveRoute(new URL('http://x/post'));
      expect(archive.posts).toHaveLength(7);
      expect(await getHomeFeedPage('1')).toMatchObject({ page: 1, hasNextPage: true });
      const total = (await getHomeFeedPosts(100)).length;
      const last = Math.ceil(total / 7);
      const home = await getHomeFeedPage(String(last));
      expect(home.posts).toHaveLength(total - (last - 1) * 7);
      expect(home).toMatchObject({ page: last, hasNextPage: false });
      expect(await getHomeFeedPosts()).toHaveLength(7);
    } finally {
      await send('PATCH', '/api/v1/settings', { postsPerPage: 50 });
    }
  });
});
