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
import { newsSitemapXml } from '../../src/server/services/content/sitemap.js';
import { resetIndexingCache } from '../../src/server/services/content/search-visibility.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { resolveRoute } from '../../src/server/services/themes/route-resolver.js';
import { getRouteSeo } from '../../src/server/theme-api.js';

// Lane D: task 116 term SEO fields reach the archive head, a noindex post
// stays out of the news sitemap too, and a per-crawler block (128) holds
// for llms.txt/ai.txt, not only robots.txt.
describe('lane D public/SEO/privacy gaps', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-lane-d-'));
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
      body: JSON.stringify({ siteTitle: 'Lane D', adminUsername: 'admin', adminEmail: 'a@d.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users, terms, postTerms, siteSettings } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date().toISOString();
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id, postTypeSlug: 'post', title: `Title ${id}`, slug: id, contentBlocks: '[]', status: 'published' as const,
      authorId: admin!.id, excerpt: `Excerpt ${id}`, publishedAt: now, createdAt: now, updatedAt: now, ...extra,
    });
    await execRun(db.insert(posts).values([
      row('fresh-open'),
      row('fresh-hidden', { seoRobots: 'noindex, follow' }),
      row('in-cat'),
    ]));
    await execRun(db.insert(terms).values([{
      id: 't-lane', taxonomySlug: 'category', name: 'Lane', slug: 'lane', description: 'Visible words',
      seoTitle: 'Lane SEO title', seoDescription: 'Lane SEO description',
      canonicalUrl: 'https://example.com/lane-original', seoRobots: 'noindex, follow', createdAt: now,
    }]));
    await execRun(db.insert(postTerms).values([{ postId: 'in-cat', termId: 't-lane' }]));
    await execRun(db.insert(siteSettings).values({ key: 'ai_crawlers_blocked', value: 'GPTBot', updatedAt: now })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: 'GPTBot' } }));
    resetIndexingCache();
    publicRouteCache.invalidateAll();
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    resetIndexingCache();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('keeps a noindex post out of the news sitemap (116/117)', async () => {
    const xml = await newsSitemapXml('https://x.test', 'Lane D');
    expect(xml).toContain('/post/fresh-open');
    expect(xml).not.toContain('fresh-hidden');
  });

  it('emits the term SEO title, description, canonical and robots on its archive (116)', async () => {
    const route = await resolveRoute(new URL(`${baseUrl}/category/lane`));
    expect(route.kind).toBe('category');
    const seo = await getRouteSeo(route, new URL(`${baseUrl}/category/lane`));
    expect(seo.mayoTitle).toBe('Lane SEO title');
    expect(seo.mayoDescription).toBe('Lane SEO description');
    expect(seo.mayoCanonical).toBe('https://example.com/lane-original');
    expect(seo.mayoRobots).toBe('noindex, follow');
  });

  it('holds a per-crawler block for llms.txt and ai.txt, not only robots.txt (128)', async () => {
    const blocked = await fetch(`${baseUrl}/llms.txt`, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GPTBot/1.2)' } });
    expect(blocked.status).toBe(404);
    const allowed = await fetch(`${baseUrl}/llms.txt`, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ClaudeBot/1.0)' } });
    expect(allowed.status).toBe(200);
    const ai = await (await fetch(`${baseUrl}/ai.txt`)).text();
    expect(ai).toContain('User-Agent: GPTBot\nDisallow: /');
    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    expect(robots).toContain('User-agent: GPTBot');
  });

  it('hides the llms files from everyone when AI crawlers are off for the whole site', async () => {
    const { db } = getDatabase();
    const { siteSettings } = schemaFor(db);
    const set = async (value: string) => {
      await execRun(db.insert(siteSettings).values({ key: 'ai_crawlers_allowed', value, updatedAt: new Date().toISOString() })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value } }));
      resetIndexingCache();
    };
    await set('false');
    try {
      for (const path of ['/llms.txt', '/llms-full.txt']) {
        for (const agent of ['Mozilla/5.0', '']) {
          expect((await fetch(`${baseUrl}${path}`, { headers: { 'User-Agent': agent } })).status, `${path} "${agent}"`).toBe(404);
        }
      }
    } finally {
      await set('true');
    }
  });
});
