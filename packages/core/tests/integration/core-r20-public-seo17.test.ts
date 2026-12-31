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

// Round-20 public/SEO: date and search feeds, legacy WordPress addresses,
// author contact cards, feed/sitemap/robots noindex, archive feed autodiscovery.
describe('core r20 public seo17', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const get = (path: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r20-seo17-'));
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
    const { posts, users, terms, postTerms } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = '2026-12-20T10:00:00.000Z';
    await execRun(
      db.insert(users).values([
        { id: 'u-bea', username: 'bea', email: 'bea@s.test', passwordHash: 'x', displayName: 'Bea B', avatarUrl: '/uploads/bea.png', roleId: admin!.roleId, status: 'active', createdAt: now, updatedAt: now },
        { id: 'u-sue', username: 'sue', email: 'sue@s.test', passwordHash: 'x', displayName: 'Sue', roleId: admin!.roleId, status: 'suspended', createdAt: now, updatedAt: now },
        { id: 'u-idle', username: 'idle', email: 'idle@s.test', passwordHash: 'x', displayName: 'Idle', roleId: admin!.roleId, status: 'active', createdAt: now, updatedAt: now },
      ])
    );
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      postTypeSlug: 'post',
      title: `Title ${id}`,
      slug: id,
      contentBlocks: '[]',
      status: 'published' as const,
      authorId: 'u-bea',
      excerpt: `Excerpt ${id}`,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
      ...extra,
    });
    await execRun(
      db.insert(posts).values([
        row('dec-post', { title: 'December zebrafish news' }),
        row('nov-post', { publishedAt: '2026-11-05T10:00:00.000Z', createdAt: '2026-11-05T10:00:00.000Z' }),
        row('dec-members', { title: 'Members zebrafish', visibility: 'members' }),
        row('dec-draft', { title: 'Draft zebrafish', status: 'draft' }),
        row('sue-post', { authorId: 'u-sue' }),
      ])
    );
    await execRun(db.insert(terms).values([{ id: 't-news', taxonomySlug: 'category', name: 'News', slug: 'news', createdAt: now }]));
    await execRun(db.insert(postTerms).values([{ postId: 'dec-post', termId: 't-news' }]));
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

  it('serves date feeds for a year, month and day, and 404s impossible periods', async () => {
    const year = await get('/2026/feed.xml');
    expect(year.status).toBe(200);
    expect(year.headers.get('x-robots-tag')).toBe('noindex, follow');
    const yearXml = await year.text();
    expect(yearXml).toContain('Posts from 2026');
    expect(yearXml).toContain('/post/dec-post</link>');
    expect(yearXml).toContain('/post/nov-post</link>');
    expect(yearXml).not.toContain('dec-members');
    expect(yearXml).not.toContain('dec-draft');

    const month = await (await get('/2026/12/feed.atom')).text();
    expect(month).toContain('dec-post');
    expect(month).not.toContain('nov-post');

    const day = (await (await get('/2026/12/20/feed.json')).json()) as { title: string; home_page_url: string; items: Array<{ url: string }> };
    expect(day.title).toContain('2026-12-20');
    expect(day.home_page_url).toContain('/2026/12/20');
    expect(day.items.map((i) => i.url).join(' ')).toContain('/post/dec-post');

    const empty = await get('/2025/03/feed.xml');
    expect(empty.status).toBe(200);
    expect(await empty.text()).not.toContain('<item>');

    for (const path of ['/2026/13/feed.xml', '/2026/02/30/feed.xml', '/2025/02/29/feed.json']) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it('serves a search feed of public posts only and refuses a blank query', async () => {
    const res = await get('/search/feed.xml?q=zebrafish');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, follow');
    const xml = await res.text();
    expect(xml).toContain('Search: zebrafish');
    expect(xml).toContain('/post/dec-post</link>');
    expect(xml).not.toContain('dec-members');
    expect(xml).not.toContain('dec-draft');

    const alias = await (await get('/search/feed.json?s=zebrafish')).json();
    expect(JSON.stringify(alias)).toContain('dec-post');

    for (const path of ['/search/feed.xml', '/search/feed.xml?q=%20', `/search/feed.xml?q=${'x'.repeat(201)}`]) {
      expect((await get(path)).status, path).toBe(400);
    }
  });

  it('answers legacy WordPress addresses and migrated uploads', async () => {
    const cases: Array<[string, number, string]> = [
      ['/wp-rss.php', 301, '/feed.xml'],
      ['/wp-rss2.php', 301, '/feed.xml'],
      ['/wp-atom.php', 301, '/feed.atom'],
      ['/wp-links-opml.php', 301, '/opml.xml'],
      ['/wp-signup.php', 302, '/register'],
      ['/wp-activate.php', 302, '/login'],
      ['/index.php', 301, '/'],
      ['/index.php?p=42', 301, '/?p=42'],
      ['/wp-content/uploads/2024/01/photo.jpg', 301, '/uploads/2024/01/photo.jpg'],
    ];
    for (const [path, status, location] of cases) {
      const res = await get(path);
      expect(res.status, path).toBe(status);
      expect(res.headers.get('location'), path).toBe(location);
    }
    for (const path of ['/wp-cron.php', '/wp-trackback.php', '/wp-mail.php']) {
      expect((await get(path)).status, path).toBe(410);
    }
    const commentPost = await fetch(`${baseUrl}/wp-comments-post.php`, { method: 'POST', body: 'comment=hi', redirect: 'manual' });
    expect(commentPost.status).toBe(405);
    const feedPost = await fetch(`${baseUrl}/wp-rss.php`, { method: 'POST', redirect: 'manual' });
    expect(feedPost.status).toBe(405);
    expect((await get('/wp-content/uploads/%2e%2e/secret.txt')).status).toBe(404);
  });

  it('serves an author contact card without an email, only for publishing authors', async () => {
    const res = await get('/author/bea.vcf');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/vcard');
    expect(res.headers.get('content-disposition')).toContain('bea.vcf');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, follow');
    const card = await res.text();
    expect(card).toContain('FN:Bea B');
    expect(card).toContain('/author/bea');
    expect(card).toContain('/author/bea/feed.xml');
    expect(card).not.toContain('bea@s.test');
    expect(card.toLowerCase()).not.toContain('email');

    for (const path of ['/author/sue.vcf', '/author/idle.vcf', '/author/nobody.vcf']) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it('keeps feed documents out of indexes and advertises archive feeds in the head', async () => {
    for (const path of ['/feed.xml', '/category/news/feed.xml', '/robots.txt', '/sitemap.xml']) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-robots-tag'), path).toBe('noindex, follow');
    }
    const rss = await (await get('/feed.xml')).text();
    expect(rss).toContain('<category domain="');
    expect(rss).toContain('/category/news">News</category>');
    expect(rss).toContain('<textInput>');
    expect(rss).toContain('<name>q</name>');

    const archive = await (await fetch(`${baseUrl}/category/news`)).text();
    expect(archive).toContain('href="/category/news/feed.xml"');
    expect(archive).toContain('href="/category/news/feed.atom"');
    const search = await (await fetch(`${baseUrl}/search?q=zebrafish`)).text();
    expect(search).toContain('href="/search/feed.xml?q=zebrafish"');
  });
});
