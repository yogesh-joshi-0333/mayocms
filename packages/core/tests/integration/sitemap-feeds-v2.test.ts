import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { sitemapXml } from '../../src/server/services/content/sitemap.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Task 117 (sitemap v2 + feeds) slice: term/author addresses, hreflang
// alternates, Atom/JSON feeds for the site, a category, a tag and an author.
describe('sitemap v2 and feeds', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-sitemap-v2-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'S & Co', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users, terms, postTerms, siteSettings } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = '2026-12-20T10:00:00.000Z';
    const newer = '2026-12-25T10:00:00.000Z';
    await execRun(db.insert(users).values([
      { id: 'u-bea', username: 'bea', email: 'bea@s.test', passwordHash: 'x', displayName: 'Bea <B>', roleId: admin!.roleId, status: 'active', createdAt: now, updatedAt: now },
      { id: 'u-sue', username: 'sue', email: 'sue@s.test', passwordHash: 'x', displayName: 'Sue', roleId: admin!.roleId, status: 'suspended', createdAt: now, updatedAt: now },
      { id: 'u-idle', username: 'idle', email: 'idle@s.test', passwordHash: 'x', displayName: 'Idle', roleId: admin!.roleId, status: 'active', createdAt: now, updatedAt: now },
    ]));
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id, postTypeSlug: 'post', title: `Title ${id}`, slug: id, contentBlocks: '[]', status: 'published' as const,
      authorId: 'u-bea', excerpt: `Excerpt ${id}`, publishedAt: now, createdAt: now, updatedAt: now, ...extra,
    });
    await execRun(db.insert(posts).values([
      row('hello', { title: 'Hello & welcome', updatedAt: newer, translationGroupId: 'g1' }),
      row('hello-gu', { locale: 'gu', translationGroupId: 'g1' }),
      row('second', { publishedAt: newer, updatedAt: newer }),
      row('members-only', { visibility: 'members' }),
      row('draft-post', { status: 'draft' }),
      row('sue-post', { authorId: 'u-sue' }),
    ]));
    await execRun(db.insert(terms).values([
      { id: 't-news', taxonomySlug: 'category', name: 'News & Views', slug: 'news', createdAt: now },
      { id: 't-secret', taxonomySlug: 'category', name: 'Secret', slug: 'secret-cat', createdAt: now },
      { id: 't-empty', taxonomySlug: 'category', name: 'Empty', slug: 'empty-cat', createdAt: now },
      { id: 't-fresh', taxonomySlug: 'post_tag', name: 'Fresh', slug: 'fresh', createdAt: now },
      { id: 't-draft', taxonomySlug: 'post_tag', name: 'Drafty', slug: 'drafty', createdAt: now },
    ]));
    await execRun(db.insert(postTerms).values([
      { postId: 'hello', termId: 't-news' },
      { postId: 'second', termId: 't-news' },
      { postId: 'hello', termId: 't-fresh' },
      { postId: 'members-only', termId: 't-secret' },
      { postId: 'draft-post', termId: 't-draft' },
    ]));
    for (const [key, value] of [['default_locale', 'en'], ['supported_locales', '["en","gu"]']] as const) {
      await execRun(db.insert(siteSettings).values({ key, value, updatedAt: now }).onConflictDoUpdate({ target: siteSettings.key, set: { value } }));
    }
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('lists category and tag archives that hold a public post, and no others', async () => {
    const xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).toContain('/category/news</loc>');
    expect(xml).toContain('/tag/fresh</loc>');
    expect(xml).not.toContain('/category/secret-cat');
    expect(xml).not.toContain('/category/empty-cat');
    expect(xml).not.toContain('/tag/drafty');
  });

  it('lists active authors with a public post, not suspended or idle users', async () => {
    const xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).toContain('/author/bea</loc>');
    expect(xml).not.toContain('/author/sue');
    expect(xml).not.toContain('/author/idle');
    expect(xml).toContain('/post/sue-post</loc>'); // the post itself stays listed
  });

  it('gives home and archive addresses the newest change as lastmod', async () => {
    const xml = await sitemapXml('https://x.test');
    expect(xml).toMatch(/<loc>https:\/\/x\.test\/<\/loc><lastmod>[^<]+<\/lastmod>/); // install sample posts may be newer
    expect(xml).toMatch(/<loc>https:\/\/x\.test\/category\/news<\/loc><lastmod>2026-12-25T10:00:00\.000Z<\/lastmod>/);
    expect(xml).toMatch(/<loc>https:\/\/x\.test\/tag\/fresh<\/loc><lastmod>2026-12-25T10:00:00\.000Z<\/lastmod>/);
  });

  it('adds hreflang alternates with x-default for translated posts', async () => {
    const xml = await sitemapXml('https://x.test');
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="en" href="https://x.test/post/hello"/>');
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="gu" href="https://x.test/gu/post/hello"/>');
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="x-default" href="https://x.test/post/hello"/>');
    // An untranslated post carries no alternates.
    expect(xml).toMatch(/<loc>https:\/\/x\.test\/post\/second<\/loc><lastmod>[^<]+<\/lastmod><\/url>/);
  });

  it('keeps every sitemap file within the size limit, archives included', async () => {
    const index = await sitemapXml('https://x.test', undefined, 3);
    expect(index).toContain('<sitemapindex');
    const files = index!.match(/sitemap-\d+\.xml/g)!.length;
    const parts = await Promise.all(Array.from({ length: files }, (_, i) => sitemapXml('https://x.test', i + 1, 3)));
    for (const part of parts) expect(part!.match(/<url>/g)!.length).toBeLessThanOrEqual(3);
    const locs = parts.join('').match(/<loc>[^<]+<\/loc>/g)!;
    expect(new Set(locs).size).toBe(locs.length);
    expect(locs).toContain('<loc>https://x.test/category/news</loc>');
    expect(locs).toContain('<loc>https://x.test/author/bea</loc>');
  });

  it('serves an Atom feed with author, category and self link', async () => {
    const res = await fetch(`${baseUrl}/feed.atom`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/atom+xml');
    const xml = await res.text();
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom"');
    expect(xml).toContain('rel="self"');
    expect(xml).toContain('/feed.atom');
    expect(xml).toContain('<title>Hello &#38; welcome</title>');
    expect(xml).toContain('<name>Bea &#60;B&#62;</name>');
    expect(xml).toContain('<category term="news" scheme="http://localhost:4444/category" label="News &#38; Views"/>');
    expect(xml).not.toContain('members-only');
    expect(xml).not.toContain('draft-post');
  });

  it('serves a JSON Feed with the same public posts', async () => {
    const res = await fetch(`${baseUrl}/feed.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/feed+json');
    const feed = (await res.json()) as { version: string; title: string; feed_url: string; items: Array<Record<string, unknown>> };
    expect(feed.version).toBe('https://jsonfeed.org/version/1.1');
    expect(feed.title).toContain('S & Co');
    expect(feed.feed_url).toContain('/feed.json');
    const hello = feed.items.find((i) => String(i.url).endsWith('/post/hello'));
    expect(hello).toBeTruthy();
    expect(hello!.title).toBe('Hello & welcome');
    expect(hello!.tags).toContain('News & Views');
    expect(JSON.stringify(feed)).not.toContain('members-only');
  });

  it('serves category, tag and author feeds in all three formats', async () => {
    for (const path of ['/category/news/feed.xml', '/category/news/feed.atom', '/category/news/feed.json']) {
      const res = await fetch(`${baseUrl}${path}`);
      expect(res.status, path).toBe(200);
      const body = await res.text();
      expect(body, path).toContain('hello');
      expect(body, path).toContain('second');
      expect(body, path).not.toContain('sue-post');
    }
    const tag = await (await fetch(`${baseUrl}/tag/fresh/feed.xml`)).text();
    expect(tag).toContain('/post/hello');
    expect(tag).not.toContain('/post/second');
    const author = await (await fetch(`${baseUrl}/author/bea/feed.json`)).json() as { items: Array<{ url: string }> };
    expect(author.items.map((i) => i.url).join(' ')).toContain('/post/hello');
    expect(author.items.map((i) => i.url).join(' ')).not.toContain('sue-post');
    const authorAtom = await (await fetch(`${baseUrl}/author/bea/feed.atom`)).text();
    expect(authorAtom).toContain('Bea');
  });

  it('answers 404 for an unknown term or author feed, 200 empty for an empty term', async () => {
    expect((await fetch(`${baseUrl}/category/nope/feed.xml`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/tag/nope/feed.atom`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/author/nope/feed.json`)).status).toBe(404);
    const empty = await fetch(`${baseUrl}/category/empty-cat/feed.xml`);
    expect(empty.status).toBe(200);
    expect(await empty.text()).not.toContain('<item>');
  });

  it('advertises the Atom and JSON feeds in the page head', async () => {
    const home = await (await fetch(`${baseUrl}/`)).text();
    expect(home).toContain('href="/feed.xml"');
    expect(home).toContain('href="/feed.atom"');
    expect(home).toContain('href="/feed.json"');
  });

  it('keeps redirects from shadowing the new feed addresses', () => {
    expect(isReservedPath('/feed.atom')).toBe(true);
    expect(isReservedPath('/feed.json')).toBe(true);
    expect(isReservedPath('/category/news/feed.xml')).toBe(true);
    expect(isReservedPath('/tag/fresh/feed.atom')).toBe(true);
    expect(isReservedPath('/author/bea/feed.json')).toBe(true);
    expect(isReservedPath('/category/news')).toBe(false);
  });
});
