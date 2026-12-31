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
import { getAlternates, getRouteSeo, resolveRoute } from '../../src/server/theme-api.js';

// TASKS R8 (SEO step 3): BreadcrumbList JSON-LD, rel="prev" / rel="next" on paged lists, x-default hreflang.
describe('SEO step 3', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let enId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const html = async (path: string) => (await fetch(`${baseUrl}${path}`)).text();

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-seo3-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Crumbs', adminUsername: 'admin', adminEmail: 'a@a.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@a.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const term = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' });
    const termId = ((await term.json()) as { data: { term: { id: string } } }).data.term.id;
    for (let n = 1; n <= 5; n++) {
      const res = await send('POST', '/api/v1/content/post', { title: `Item ${n}`, slug: `item-${n}`, status: 'published', contentBlocks: [], termIds: [termId] });
      expect(res.status, await res.clone().text()).toBe(201);
    }
    expect((await send('PATCH', '/api/v1/settings', { postsPerPage: 2 })).status).toBe(200);
    expect((await send('PUT', '/api/v1/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'fr'] })).status).toBe(200);
    const en = await send('POST', '/api/v1/content/post', { title: 'Hello', slug: 'hello-en', locale: 'en', status: 'published' });
    enId = ((await en.json()) as { data: { post: { id: string } } }).data.post.id;
    const fr = await send('POST', '/api/v1/content/post', { title: 'Bonjour', slug: 'hello-fr', locale: 'fr', status: 'published' });
    const frId = ((await fr.json()) as { data: { post: { id: string } } }).data.post.id;
    expect((await send('POST', `/api/v1/content/post/${enId}/translations/link`, { targetPostId: frId })).status).toBe(200);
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

  it('gives a post in a category a Home › category › post trail', async () => {
    const url = new URL('http://x/post/item-1');
    const seo = await getRouteSeo(await resolveRoute(url), url);
    expect(seo.mayoBreadcrumbs?.map((c) => c.name)).toEqual(['Crumbs', 'News', 'Item 1']);
    expect(seo.mayoBreadcrumbs?.[1]?.url).toMatch(/\/category\/news$/);
    expect(seo.mayoBreadcrumbs?.[2]?.url).toMatch(/\/post\/item-1$/);

    const page = await html('/post/item-1');
    expect(page).toContain('"@type":"BreadcrumbList"');
    expect(page).toMatch(/"position":2,"name":"News","item":"[^"]*\/category\/news"/);
  });

  it('a post with no chosen category gets the default category trail', async () => {
    // Task 61: a new post with no category is filed under the default
    // category (seeded Uncategorized), so its trail names that category.
    const url = new URL('http://x/post/hello-en');
    const seo = await getRouteSeo(await resolveRoute(url), url);
    expect(seo.mayoBreadcrumbs?.map((c) => c.name)).toEqual(['Crumbs', 'Uncategorized', 'Hello']);
    expect(seo.mayoBreadcrumbs?.[1]?.url).toMatch(/\/category\/uncategorized$/);
    expect(await html('/post/hello-en')).toContain('"@type":"BreadcrumbList"');
  });

  it('links the pages of a category archive with rel prev and next', async () => {
    const first = await html('/category/news');
    expect(first).toMatch(/<link rel="next" href="[^"]*\/category\/news\?page=2"/);
    expect(first).not.toContain('rel="prev"');
    const middle = await html('/category/news?page=2');
    expect(middle).toMatch(/<link rel="prev" href="[^"]*\/category\/news"/);
    expect(middle).toMatch(/<link rel="next" href="[^"]*\/category\/news\?page=3"/);
    const last = await html('/category/news?page=3');
    expect(last).toMatch(/<link rel="prev" href="[^"]*\/category\/news\?page=2"/);
    expect(last).not.toContain('rel="next"');
  });

  it('links the pages of the home feed', async () => {
    expect(await html('/')).toMatch(/<link rel="next" href="[^"]*\/\?page=2"/);
    expect(await html('/?page=2')).toMatch(/<link rel="prev" href="[^"]*\/"/);
  });

  it('adds an x-default alternate for the default-language translation', async () => {
    const alternates = await getAlternates(enId, 'https://example.com');
    expect(alternates).toContainEqual({ locale: 'x-default', href: 'https://example.com/post/hello-en' });

    const res = await fetch(`${baseUrl}/fr/post/hello-fr`);
    expect(res.headers.get('link')).toContain('hreflang="x-default"');
    const page = await res.text();
    expect(page).toMatch(/<link rel="alternate" hreflang="x-default" href="[^"]*\/post\/hello-en"/);
    expect(page).not.toContain('og:locale:alternate" content="x-default');
  });
});
