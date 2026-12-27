import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resolveRoute } from '../../src/server/services/themes/route-resolver.js';

describe('resolveRoute', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-route-resolver-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Themes',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const ptRes = await send('POST', '/api/v1/schema/post-types', {
      slug: 'products',
      singularName: 'Product',
      pluralName: 'Products',
      hasArchive: true,
    });
    expect(ptRes.status).toBe(201);

    const catRes = await (
      await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' })
    ).json() as { data: { term: { id: string } } };

    await send('POST', '/api/v1/content/page', {
      title: 'About Us',
      slug: 'about-us',
      status: 'published',
    });

    await send('POST', '/api/v1/content/post', {
      title: 'Launch Day',
      slug: 'launch-day',
      status: 'published',
      termIds: [catRes.data.term.id],
    });

    await send('POST', '/api/v1/content/products', {
      title: 'Ceramic Mug',
      slug: 'mug',
      status: 'published',
    });
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('home feed lists blog posts only, not pages or custom post types', async () => {
    const home = await resolveRoute(new URL('http://x/'));
    expect(home.kind).toBe('index');
    const feed = home.posts ?? [];
    expect(feed.map((p) => p.slug)).toContain('launch-day');
    expect(feed.map((p) => p.slug)).not.toContain('about-us');
    expect(feed.map((p) => p.slug)).not.toContain('mug');
    expect(feed.every((p) => p.postTypeSlug === 'post')).toBe(true);
    const src = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');
    // The default theme and HTML themes use the same home feed.
    expect(src('src/client/pages/index.astro')).toContain('getHomeFeedPage(');
    expect(src('src/server/services/themes/theme-service.ts')).toContain('getHomeFeedPosts(');
  });

  it('resolves index, pages, posts, custom post types, categories, search, and 404', async () => {
    expect(await resolveRoute(new URL('http://x/'))).toMatchObject({ kind: 'index', status: 200 });
    expect(await resolveRoute(new URL('http://x/about-us'))).toMatchObject({
      kind: 'page',
      slugOrType: 'about-us',
      status: 200,
      post: { slug: 'about-us' },
    });
    expect(await resolveRoute(new URL('http://x/post/launch-day'))).toMatchObject({
      kind: 'single',
      slugOrType: 'post',
      status: 200,
      post: { slug: 'launch-day' },
    });
    expect(await resolveRoute(new URL('http://x/products'))).toMatchObject({
      kind: 'archive',
      slugOrType: 'products',
      status: 200,
      archive: { slug: 'products' },
    });
    expect(await resolveRoute(new URL('http://x/products/mug'))).toMatchObject({
      kind: 'single',
      slugOrType: 'products',
      status: 200,
      post: { slug: 'mug' },
    });
    expect(await resolveRoute(new URL('http://x/category/news'))).toMatchObject({
      kind: 'category',
      slugOrType: 'news',
      status: 200,
      term: { taxonomy: 'category', slug: 'news' },
    });
    expect(await resolveRoute(new URL('http://x/search?q=launch'))).toMatchObject({
      kind: 'search',
      status: 200,
      query: 'launch',
    });
    expect(await resolveRoute(new URL('http://x/nope'))).toMatchObject({ kind: '404', status: 404 });
  });

  it('resolves tag and author archives, and 404s unknown authors', async () => {
    const tagRes = await (
      await send('POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Guides', slug: 'guides' })
    ).json() as { data: { term: { id: string } } };
    await send('POST', '/api/v1/content/post', {
      title: 'Tagged Post',
      slug: 'tagged-post',
      status: 'published',
      termIds: [tagRes.data.term.id],
    });
    const tag = await resolveRoute(new URL('http://x/tag/guides'));
    expect(tag).toMatchObject({ kind: 'tag', slugOrType: 'guides', status: 200, term: { taxonomy: 'post_tag', slug: 'guides' } });
    expect((tag.posts ?? []).map((p) => p.slug)).toContain('tagged-post');

    const author = await resolveRoute(new URL('http://x/author/admin'));
    expect(author).toMatchObject({ kind: 'author', slugOrType: 'admin', status: 200, archive: { slug: 'author' } });
    expect((author.posts ?? []).map((p) => p.slug)).toContain('launch-day');
    expect((author.posts ?? []).every((p) => p.postTypeSlug === 'post')).toBe(true);
    expect(await resolveRoute(new URL('http://x/author/no-such-user'))).toMatchObject({ kind: '404', status: 404 });
  });

  it('home feed pages with ?page and tells the theme when older posts exist', async () => {
    for (let i = 0; i < 13; i++) {
      const res = await send('POST', '/api/v1/content/post', { title: `Paged ${i}`, slug: `paged-${i}`, status: 'published' });
      expect(res.status).toBe(201);
    }
    const first = await resolveRoute(new URL('http://x/'));
    expect(first).toMatchObject({ kind: 'index', page: 1, hasNextPage: true });
    expect(first.posts).toHaveLength(10); // seeded "Posts per page" (scan B8)
    const second = await resolveRoute(new URL('http://x/?page=2'));
    expect(second).toMatchObject({ kind: 'index', page: 2 });
    expect((second.posts ?? []).length).toBeGreaterThan(0);
    const firstSlugs = new Set((first.posts ?? []).map((p) => p.slug));
    expect((second.posts ?? []).some((p) => firstSlugs.has(p.slug))).toBe(false);
    const src = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');
    expect(src('themes/default/templates/HomeTemplate.astro')).toContain('rel="next"');
    expect(src('src/client/pages/index.astro')).toContain('hasNextPage');
    expect(src('src/server/services/themes/astro-router-template.ts')).toContain('hasNextPage={route.hasNextPage}');
  });
});
