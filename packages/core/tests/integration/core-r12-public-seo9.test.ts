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
import { resetIndexingCache } from '../../src/server/services/content/search-visibility.js';

// Round 12 public/SEO: pretty pagination 301s, feed autodiscovery Link header,
// current AI crawler tokens in robots.txt, reading time in the default theme.
describe('round 12 public/SEO', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r12-public-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    resetIndexingCache();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'R12 Site', adminUsername: 'admin', adminEmail: 'a@r12.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users, terms, postTerms, redirects, customPostTypes, siteSettings } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = '2026-12-20T10:00:00.000Z';
    const longText = Array(450).fill('word').join(' ');
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id, postTypeSlug: 'post', title: `Title ${id}`, slug: id, contentBlocks: '[]', status: 'published' as const,
      authorId: admin!.id, excerpt: `Excerpt ${id}`, publishedAt: now, createdAt: now, updatedAt: now, ...extra,
    });
    await execRun(db.insert(customPostTypes).values([
      { id: 'cpt-books', slug: 'books', singularName: 'Book', pluralName: 'Books', hasArchive: true, createdAt: now },
      { id: 'cpt-notes', slug: 'notes', singularName: 'Note', pluralName: 'Notes', hasArchive: false, createdAt: now },
    ]));
    await execRun(db.insert(posts).values([
      row('hello-r12', {
        contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: longText }] }]),
      }),
      // A published page whose slug is a number: /page/7 names this page, not home page 7.
      row('seven', { postTypeSlug: 'page', slug: '7', title: 'Seven' }),
      row('book-one', { postTypeSlug: 'books' }),
    ]));
    await execRun(db.insert(terms).values([
      { id: 't-news', taxonomySlug: 'category', name: 'News', slug: 'news', createdAt: now },
      { id: 't-fresh', taxonomySlug: 'post_tag', name: 'Fresh', slug: 'fresh', createdAt: now },
    ]));
    await execRun(db.insert(postTerms).values([
      { postId: 'hello-r12', termId: 't-news' },
      { postId: 'hello-r12', termId: 't-fresh' },
    ]));
    // An owner's redirect for a pretty address wins over the pagination alias.
    await execRun(db.insert(redirects).values([
      { id: 'r-owner', fromPath: '/tag/fresh/page/2', toUrl: '/post/hello-r12', statusCode: 302, createdAt: now },
    ]));
    await execRun(
      db.insert(siteSettings).values({ key: 'ai_crawlers_allowed', value: 'false', updatedAt: now })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: 'false' } })
    );
    resetIndexingCache();
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await closeDatabase();
    rmSync(siteDir, { recursive: true, force: true });
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
  });

  const get = (path: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });

  it('301s pretty pagination to the canonical list address', async () => {
    const home = await get('/page/2?utm_source=x');
    expect(home.status).toBe(301);
    expect(home.headers.get('location')).toBe('/?utm_source=x&page=2');

    const first = await get('/page/1');
    expect(first.status).toBe(301);
    expect(first.headers.get('location')).toBe('/');

    const category = await get('/category/news/page/3');
    expect(category.status).toBe(301);
    expect(category.headers.get('location')).toBe('/category/news?page=3');

    const author = await get('/author/admin/page/2/');
    expect(author.status).toBe(301);
    expect(author.headers.get('location')).toBe('/author/admin?page=2');

    const type = await get('/books/page/2');
    expect(type.status).toBe(301);
    expect(type.headers.get('location')).toBe('/books?page=2');
  });

  it('leaves real content, owner redirects and non-archives alone', async () => {
    // The numeric page slug keeps its address (no pagination redirect).
    const seven = await get('/page/7');
    expect(seven.headers.get('location') ?? '').not.toContain('?page=7');

    const owner = await get('/tag/fresh/page/2');
    expect(owner.status).toBe(302);
    expect(owner.headers.get('location')).toBe('/post/hello-r12');

    // A type without an archive is not a list: no alias is invented for it.
    const notes = await get('/notes/page/2');
    expect(notes.headers.get('location') ?? '').not.toContain('/notes?page=2');

    const junk = await get('/page/two');
    expect(junk.headers.get('location') ?? '').not.toContain('page=');
  });

  it('sends feed autodiscovery as a Link header, archive feed first', async () => {
    const post = await get('/post/hello-r12');
    expect(post.status).toBe(200);
    const link = post.headers.get('link') ?? '';
    expect(link).toContain('</feed.xml>; rel="alternate"; type="application/rss+xml"');
    expect(link).toContain('</feed.json>; rel="alternate"; type="application/feed+json"');

    const archive = await get('/category/news');
    expect(archive.status).toBe(200);
    expect((archive.headers.get('link') ?? '').startsWith('</category/news/feed.xml>')).toBe(true);

    const login = await get('/login');
    expect(login.headers.get('link') ?? '').not.toContain('/feed.xml');
  });

  it('turns away the current AI crawlers in robots.txt when the owner said so', async () => {
    const robots = await get('/robots.txt');
    expect(robots.status).toBe(200);
    const text = await robots.text();
    for (const bot of ['Applebot-Extended', 'OAI-SearchBot', 'Claude-SearchBot', 'Perplexity-User', 'Amazonbot', 'meta-externalfetcher']) {
      expect(text).toContain(`User-agent: ${bot}\nDisallow: /`);
    }
    expect(text).toContain('Sitemap:');
  });

  it('shows reading time in the default theme byline', async () => {
    const post = await get('/post/hello-r12');
    const html = await post.text();
    expect(html).toContain('3 min read');
  });
});
