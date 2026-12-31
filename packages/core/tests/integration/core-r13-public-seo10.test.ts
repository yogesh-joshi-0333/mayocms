import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetIndexingCache } from '../../src/server/services/content/search-visibility.js';

// Round 13 public/SEO: feed paging (?page=N), the TDM reservation document and
// gzipped sitemaps. Local only, nothing pushed.
describe('round 13 public/SEO', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r13-public-'));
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
      body: JSON.stringify({ siteTitle: 'R13 Site', adminUsername: 'admin', adminEmail: 'a@r13.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    // 25 public posts, oldest first: post-01 … post-25, plus the installer's
    // sample post (newest of all): 26 in the feed, so page 2 holds 6.
    const rows = Array.from({ length: 25 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      const at = `2026-12-${n}T10:00:00.000Z`;
      return {
        id: `post-${n}`, postTypeSlug: 'post', title: `Post ${n}`, slug: `post-${n}`,
        contentBlocks: '[]', status: 'published' as const, authorId: admin!.id,
        excerpt: `Excerpt ${n}`, publishedAt: at, createdAt: at, updatedAt: at,
      };
    });
    await execRun(db.insert(posts).values(rows));
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true });
  });

  it('pages the site feed: newest 20, then the older 6, in every format', async () => {
    const rss1 = await (await fetch(`${baseUrl}/feed.xml`)).text();
    expect(rss1).toContain('/post/post-25');
    expect(rss1).toContain('/post/post-07');
    expect(rss1).not.toContain('/post/post-06');
    expect(rss1).toContain('rel="next"');
    expect(rss1).toContain('/feed.xml?page=2');
    expect(rss1).not.toContain('rel="prev"');

    const rss2 = await (await fetch(`${baseUrl}/feed.xml?page=2`)).text();
    expect(rss2).toContain('/post/post-06');
    expect(rss2).toContain('/post/post-01');
    expect(rss2).not.toContain('/post/post-07');
    expect(rss2).toContain('rel="prev"');
    expect(rss2).not.toContain('rel="next"');
    // Self link names page 2; prev drops the parameter (bare feed = page 1).
    expect(rss2).toContain('/feed.xml?page=2" rel="self"');

    const atom2 = await (await fetch(`${baseUrl}/feed.atom?page=2`)).text();
    expect(atom2).toContain('<link rel="prev"');
    expect(atom2).not.toContain('<link rel="next"');

    const json1 = (await (await fetch(`${baseUrl}/feed.json`)).json()) as { items: unknown[]; next_url?: string };
    expect(json1.items).toHaveLength(20);
    expect(json1.next_url).toContain('/feed.json?page=2');
    const json2 = (await (await fetch(`${baseUrl}/feed.json?page=2`)).json()) as { items: unknown[]; next_url?: string; feed_url: string };
    expect(json2.items).toHaveLength(6);
    expect(json2.next_url).toBeUndefined();
    expect(json2.feed_url).toContain('/feed.json?page=2');
  });

  it('a page past the end is an empty feed; junk pages are 400', async () => {
    const res = await fetch(`${baseUrl}/feed.json?page=3`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[]; next_url?: string };
    expect(body.items).toHaveLength(0);
    expect(body.next_url).toBeUndefined();
    for (const bad of ['0', '-1', 'abc', '1.5', '1001']) {
      expect((await fetch(`${baseUrl}/feed.xml?page=${bad}`)).status).toBe(400);
    }
    expect((await fetch(`${baseUrl}/feed.xml?page=2&page=3`)).status).toBe(400);
    // An unknown archive still 404s, paged or not.
    expect((await fetch(`${baseUrl}/category/nope/feed.xml?page=2`)).status).toBe(404);
  });

  it('serves the TDM reservation document from the owner switches', async () => {
    const res = await fetch(`${baseUrl}/.well-known/tdmrep.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual([{ location: '/', 'tdm-reservation': 0 }]);

    const { db } = getDatabase();
    const { siteSettings } = schemaFor(db);
    const now = new Date().toISOString();
    await execRun(
      db.insert(siteSettings).values({ key: 'ai_crawlers_allowed', value: 'false', updatedAt: now })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: 'false' } })
    );
    resetIndexingCache();
    expect(await (await fetch(`${baseUrl}/.well-known/tdmrep.json`)).json()).toEqual([
      { location: '/', 'tdm-reservation': 1 },
    ]);
    // robots.txt says the same thing in its own language.
    expect(await (await fetch(`${baseUrl}/robots.txt`)).text()).toContain('User-agent: GPTBot');
  });

  it('serves gzipped sitemaps identical to the plain ones', async () => {
    const plain = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(plain).toContain('/post/post-01');
    const res = await fetch(`${baseUrl}/sitemap.xml.gz`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/gzip');
    const zipped = Buffer.from(await res.arrayBuffer());
    expect(zipped[0]).toBe(0x1f);
    expect(zipped[1]).toBe(0x8b);
    expect(gunzipSync(zipped).toString('utf8')).toBe(plain);
    // A sitemap page that does not exist 404s in both forms.
    expect((await fetch(`${baseUrl}/sitemap-99.xml`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/sitemap-99.xml.gz`)).status).toBe(404);
  });
});
