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

// Round 14 public/SEO: speculation rules, OPML feed directory, Markdown versions.
describe('r14 public seo11', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r14-seo-'));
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
      body: JSON.stringify({ siteTitle: 'Ann & Bo', adminUsername: 'admin', adminEmail: 'a@r14.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users, terms, postTerms } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date(Date.now() - 86_400_000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const blocks = JSON.stringify([
      { type: 'paragraph', content: [{ type: 'text', text: 'Hello markdown readers.' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'A section' }] },
    ]);
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id, postTypeSlug: 'post', title: `Title ${id}`, slug: id, contentBlocks: blocks, status: 'published' as const,
      authorId: admin!.id, excerpt: `Excerpt ${id}`, publishedAt: now, createdAt: now, updatedAt: now, ...extra,
    });
    await execRun(db.insert(posts).values([
      row('hello-md', { title: 'Hello & welcome' }),
      row('members-md', { visibility: 'members' }),
      row('future-md', { publishedAt: future }),
      row('draft-md', { status: 'draft' }),
      row('about-r14', { postTypeSlug: 'page', title: 'About us' }),
    ]));
    await execRun(db.insert(terms).values([
      { id: 't-news', taxonomySlug: 'category', name: 'News & Views', slug: 'news', createdAt: now },
      { id: 't-secret', taxonomySlug: 'category', name: 'Secret', slug: 'secret-cat', createdAt: now },
      { id: 't-future', taxonomySlug: 'post_tag', name: 'Later', slug: 'later', createdAt: now },
    ]));
    await execRun(db.insert(postTerms).values([
      { postId: 'hello-md', termId: 't-news' },
      { postId: 'members-md', termId: 't-secret' },
      { postId: 'future-md', termId: 't-future' },
    ]));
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

  it('serves speculation rules and points public HTML at them', async () => {
    const res = await fetch(`${baseUrl}/speculation-rules.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/speculationrules+json');
    const doc = (await res.json()) as { prefetch: Array<{ eagerness: string }> };
    expect(doc.prefetch[0]!.eagerness).toBe('moderate');
    const home = await fetch(`${baseUrl}/`, { headers: { Accept: 'text/html' } });
    expect(home.headers.get('speculation-rules')).toBe('"/speculation-rules.json"');
    const feed = await fetch(`${baseUrl}/feed.xml`, { headers: { Accept: 'text/html' } });
    expect(feed.headers.get('speculation-rules')).toBeNull();
  });

  it('lists only readable feeds in the OPML directory', async () => {
    const res = await fetch(`${baseUrl}/opml.xml`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('opml');
    const xml = await res.text();
    expect(xml).toContain('/feed.xml"');
    expect(xml).toContain('News &#38; Views');
    expect(xml).toContain('/category/news/feed.xml"');
    expect(xml).toContain('/author/admin/feed.xml"');
    expect(xml).not.toContain('secret-cat');
    expect(xml).not.toContain('/tag/later/');
  });

  it('serves a Markdown version of public posts and pages only', async () => {
    const res = await fetch(`${baseUrl}/post/hello-md.md`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('link')).toContain('/post/hello-md>; rel="canonical"');
    const md = await res.text();
    expect(md).toContain('title: "Hello & welcome"');
    expect(md).toContain('# Hello & welcome');
    expect(md).toContain('Hello markdown readers.');
    expect(md).toContain('## A section');
    expect(md).toContain('categories: ["News & Views"]');
    const page = await fetch(`${baseUrl}/about-r14.md`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('# About us');
    for (const path of ['/post/members-md.md', '/post/future-md.md', '/post/draft-md.md', '/post/nope.md', '/nope.md']) {
      expect((await fetch(`${baseUrl}${path}`)).status, path).toBe(404);
    }
  });
});
