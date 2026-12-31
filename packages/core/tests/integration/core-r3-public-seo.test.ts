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
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { exportPersonalData } from '../../src/server/services/privacy/personal-data.js';

// Round 3 public/SEO/privacy leftovers: news sitemap, richer feeds, future-post
// exclusion, redirect query preservation, 410 suggestions, consent_changed hook,
// personal-data export revisions/audit/counts. (Tasks 117/118/119/120/126/127.)
describe('core r3 public seo privacy', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const consentChoices: string[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r3-seo-'));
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
      body: JSON.stringify({ siteTitle: 'News & Co', adminUsername: 'admin', adminEmail: 'a@r3.test', adminPassword: 'Password123' }),
    });
    pluginEngine.hooks.on('consent_changed', async (payload: { choice: string }) => { consentChoices.push(payload.choice); }, 10, 'r3-demo');
    const { db } = getDatabase();
    const { posts, users, mediaAssets, redirects, postRevisions } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    await execRun(db.insert(users).values([
      { id: 'u-sue', username: 'sue', email: 'sue@r3.test', passwordHash: 'x', displayName: 'Sue', roleId: admin!.roleId, status: 'suspended', createdAt: hoursAgo(100), updatedAt: hoursAgo(100) },
    ]));
    await execRun(db.insert(mediaAssets).values([
      { id: 'm-hero', fileName: 'hero pic.webp', originalName: 'hero.png', mimeType: 'image/webp', fileSize: 10, variantsJson: '{}', uploadedBy: admin!.id, createdAt: hoursAgo(90), },
    ]));
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id, postTypeSlug: 'post', title: `Title ${id}`, slug: id,
      contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: `Body of ${id} for the feed` }] }]),
      status: 'published' as const, authorId: admin!.id, excerpt: null,
      publishedAt: hoursAgo(2), createdAt: hoursAgo(3), updatedAt: hoursAgo(1), ...extra,
    });
    await execRun(db.insert(posts).values([
      row('fresh-news', { title: 'Fresh & <News>', featuredImageId: 'm-hero' }),
      row('old-news', { publishedAt: hoursAgo(72), createdAt: hoursAgo(73) }),
      row('future-news', { publishedAt: hoursAgo(-48) }),
      row('members-news', { visibility: 'members' }),
      row('hello-wide-world', { publishedAt: hoursAgo(80), createdAt: hoursAgo(81) }),
    ]));
    await execRun(db.insert(redirects).values([
      { id: 'r1', fromPath: '/old-hello', toUrl: '/post/hello-wide-world', statusCode: 301, createdAt: hoursAgo(90), },
      { id: 'r2', fromPath: '/hello-wide-wrold', toUrl: '', statusCode: 410, createdAt: hoursAgo(90), },
    ]));
    await execRun(db.insert(postRevisions).values([
      { id: 'rev1', postId: 'fresh-news', authorId: admin!.id, title: 'Fresh draft title', contentBlocks: '[]', createdAt: hoursAgo(5) },
    ]));
  }, 120_000);

  afterAll(async () => {
    server?.close();
    await closeDatabase();
    rmSync(siteDir, { recursive: true, force: true });
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
  });

  it('news sitemap lists only the last two days of public posts; robots advertises it', async () => {
    const res = await fetch(`${baseUrl}/sitemap-news.xml`);
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('sitemap-news/0.9');
    expect(xml).toContain('/post/fresh-news');
    expect(xml).toContain('<news:name>News &amp; Co</news:name>');
    expect(xml).toContain('Fresh &amp; &#60;News&#62;');
    expect(xml).not.toContain('old-news');
    expect(xml).not.toContain('future-news');
    expect(xml).not.toContain('members-news');
    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    expect(robots).toContain('/sitemap-news.xml');
    const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(sitemap).toContain('/post/old-news');
    expect(sitemap).not.toContain('future-news');
  });

  it('feeds carry summary fallback, image, language and author; future and suspended-author feeds stay out', async () => {
    const rss = await (await fetch(`${baseUrl}/feed.xml`)).text();
    expect(rss).toContain('<language>en</language>');
    expect(rss).toContain('<lastBuildDate>');
    expect(rss).toContain('Body of fresh-news for the feed');
    expect(rss).toContain('/uploads/hero%20pic.webp');
    expect(rss).toContain('<dc:creator>');
    expect(rss).not.toContain('future-news');
    const json = (await (await fetch(`${baseUrl}/feed.json`)).json()) as { language: string; items: Array<Record<string, unknown>> };
    expect(json.language).toBe('en');
    const fresh = json.items.find((i) => String(i.url).endsWith('/post/fresh-news'))!;
    expect(String(fresh.image)).toContain('/uploads/hero%20pic.webp');
    expect((fresh.authors as Array<{ url: string }>)[0]!.url).toContain('/author/admin');
    const atom = await (await fetch(`${baseUrl}/feed.atom`)).text();
    expect(atom).toContain('rel="enclosure"');
    expect((await fetch(`${baseUrl}/author/sue/feed.xml`)).status).toBe(404);
  });

  it('redirect preserves the visitor query; 410 suggests similar public pages', async () => {
    const res = await fetch(`${baseUrl}/old-hello?utm_source=news`, { redirect: 'manual' });
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toContain('/post/hello-wide-world?utm_source=news');
    const gone = await fetch(`${baseUrl}/hello-wide-wrold`);
    expect(gone.status).toBe(410);
    const html = await gone.text();
    expect(html).toContain('href="/post/hello-wide-world"');
    expect(html).toContain('href="/search"');
    expect(html).not.toContain('members-news');
  });

  it('consent choice fires consent_changed; export carries revisions, audit entries and counts', async () => {
    const res = await fetch(`${baseUrl}/api/v1/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl },
      body: 'choice=declined&back=/',
      redirect: 'manual',
    });
    expect(res.status).toBe(303);
    await new Promise((r) => setTimeout(r, 50));
    expect(consentChoices).toContain('declined');
    const { db } = getDatabase();
    const data = await exportPersonalData(db, 'a@r3.test');
    expect(data.revisions).toHaveLength(1);
    expect(data.revisions[0]!.title).toBe('Fresh draft title');
    expect(Array.isArray(data.auditEntries)).toBe(true);
    expect(data.counts.revisions).toBe(1);
    expect(data.counts.posts).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(data)).not.toContain('passwordHash');
  });
});
