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
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { getRouteSeo, resolveRoute } from '../../src/server/theme-api.js';

// Round 7: term-archive head, preview/revision canonical+robots,
// per-type (hasArchive) sitemap wiring, targeted cache purge on post edits.
describe('core r7 public seo4', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let postId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r7-seo4-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R7 Site', adminUsername: 'admin', adminEmail: 'a@a.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@a.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    const term = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' });
    const termId = ((await term.json()) as { data: { term: { id: string } } }).data.term.id;
    await send('POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Empty', slug: 'empty' });
    const post = await send('POST', '/api/v1/content/post', {
      title: 'Hello R7', slug: 'hello-r7', status: 'published', contentBlocks: [], termIds: [termId],
    });
    expect(post.status, await post.clone().text()).toBe(201);
    postId = ((await post.json()) as { data: { post: { id: string } } }).data.post.id;
    await send('POST', '/api/v1/content/page', { title: 'About', slug: 'about', status: 'published', contentBlocks: [] });
    publicRouteCache.invalidateAll();
  });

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

  it('term archive head: breadcrumb, own feed, self canonical', async () => {
    const url = new URL('http://x/category/news');
    const seo = await getRouteSeo(await resolveRoute(url), url);
    expect(seo.mayoBreadcrumbs?.map((c) => c.name)).toEqual(['R7 Site', 'News']);
    expect(seo.mayoFeed?.rss).toBe('/category/news/feed.xml');
    expect(seo.mayoCanonical).toMatch(/\/category\/news$/);
    expect(seo.mayoRobots).toBeUndefined();

    const page = await (await fetch(`${baseUrl}/category/news`)).text();
    expect(page).toContain('"@type":"BreadcrumbList"');
    expect(page).toContain('href="/category/news/feed.xml"');
    expect(page).not.toContain('name="robots"');
  });

  it('empty term archive is noindex in header and head, links still followed', async () => {
    const res = await fetch(`${baseUrl}/tag/empty`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, follow');
    expect(await res.text()).toContain('<meta name="robots" content="noindex, follow"');
    const url = new URL('http://x/tag/empty');
    expect((await getRouteSeo(await resolveRoute(url), url)).mayoRobots).toBe('noindex, follow');
  });

  it('preview canonical points at the real post, never at /__preview, with robots meta', async () => {
    const link = await send('POST', `/api/v1/content/post/${postId}/preview-link`, {});
    const { data } = (await link.json()) as { data: { url: string } };
    const res = await fetch(`${baseUrl}${data.url}`);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    const page = await res.text();
    expect(page).toMatch(/<link rel="canonical" href="[^"]*\/post\/hello-r7"/);
    expect(page).not.toContain('rel="canonical" href="http://localhost:3000/__preview"');
    expect(page).toContain('<meta name="robots" content="noindex, nofollow"');
  });

  it('revision answers are noindex and never stored', async () => {
    const res = await send('GET', `/api/v1/content/post/${postId}/revisions`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('sitemap lists the hasArchive type archive, not the page type archive', async () => {
    publicRouteCache.invalidateAll();
    const xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).toMatch(/<loc>[^<]*\/post<\/loc>/);
    expect(xml).not.toMatch(/<loc>[^<]*\/page<\/loc>/);
    expect(xml).toContain('/post/hello-r7');
    expect(xml).toContain('/about');
    expect(xml).toContain('/category/news');
    expect(xml).not.toContain('/tag/empty');
  });

  it('post edit drops only its own cached copies; draft create drops none', async () => {
    publicRouteCache.invalidateAll();
    const seed = (key: string) => publicRouteCache.set(key, { html: 'x', statusCode: 200, contentType: 'text/html' });
    seed('/unrelated-page');
    seed('/post/hello-r7');
    seed('/');
    seed('/category/news');
    seed('xml:feed:/feed.xml');
    seed('xml:sitemap:');
    const patch = await send('PATCH', `/api/v1/content/post/${postId}`, { title: 'Hello R7 edited' });
    expect(patch.status, await patch.clone().text()).toBe(200);
    expect(publicRouteCache.get('/unrelated-page')).not.toBeNull();
    expect(publicRouteCache.get('/post/hello-r7')).toBeNull();
    expect(publicRouteCache.get('/')).toBeNull();
    expect(publicRouteCache.get('/category/news')).toBeNull();
    expect(publicRouteCache.get('xml:feed:/feed.xml')).toBeNull();
    expect(publicRouteCache.get('xml:sitemap:')).toBeNull();

    seed('/unrelated-page');
    const draft = await send('POST', '/api/v1/content/post', { title: 'Draft R7', slug: 'draft-r7', status: 'draft', contentBlocks: [] });
    expect(draft.status).toBe(201);
    expect(publicRouteCache.get('/unrelated-page')).not.toBeNull();
  });
});
