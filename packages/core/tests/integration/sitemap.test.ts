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

describe('sitemap on a large site', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const TOTAL = 620;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-sitemap-'));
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
      body: JSON.stringify({ siteTitle: 'S', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users, mediaAssets } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date().toISOString();
    const row = (i: number, extra: Record<string, unknown> = {}) => ({ id: `p${i}`, postTypeSlug: 'post', title: `Post ${i}`, slug: `bulk-${i}`, contentBlocks: '[]', status: 'published' as const, authorId: admin!.id, publishedAt: now, createdAt: now, updatedAt: now, ...extra });
    const rows = [...Array.from({ length: TOTAL }, (_, i) => row(i)), row(9001, { slug: 'a&b' }), row(9002, { slug: 'hidden-draft', status: 'draft' }), row(9003, { slug: 'for-members', visibility: 'members' })];
    const asset = (id: string, fileName: string, mimeType: string) => ({ id, fileName, originalName: fileName, mimeType, fileSize: 1, uploadedBy: admin!.id, createdAt: now, variantsJson: '{}' }); // variants_json is NOT NULL on Postgres only
    await execRun(db.insert(mediaAssets).values([asset('m1', '2026/12/cover a.webp', 'image/webp'), asset('m2', '2026/12/doc.pdf', 'application/pdf')]));
    rows.push(row(9004, { slug: 'with-cover', featuredImageId: 'm1' }), row(9005, { slug: 'with-pdf', featuredImageId: 'm2' }));
    for (let i = 0; i < rows.length; i += 100) await execRun(db.insert(posts).values(rows.slice(i, i + 100)));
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

  it('lists every public published post, not only the newest 500', async () => {
    const xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml.match(/\/post\/bulk-\d+</g)).toHaveLength(TOTAL);
    expect(xml).toContain('/post/a&amp;b<');
    expect(xml).not.toContain('hidden-draft');
    expect(xml).not.toContain('for-members');
  });

  it('lists a featured image as an image sitemap entry', async () => {
    const xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"');
    expect(xml).toMatch(/\/post\/with-cover<\/loc><lastmod>[^<]+<\/lastmod><image:image><image:loc>http:\/\/[^<]+\/uploads\/2026\/12\/cover%20a\.webp<\/image:loc><\/image:image><\/url>/);
    expect(xml).toMatch(/\/post\/with-pdf<\/loc><lastmod>[^<]+<\/lastmod><\/url>/);
    expect(xml.match(/<image:image>/g)).toHaveLength(1);
  });

  it('lists a parent category whose posts are all in its sub-categories, like the page itself shows them', async () => {
    const { db } = getDatabase();
    const { terms, postTerms } = schemaFor(db);
    const term = (id: string, parentId: string | null, seoRobots: string | null = null) =>
      ({ id, taxonomySlug: 'category', name: id, slug: id, parentId, seoRobots });
    await execRun(db.insert(terms).values([term('garden', null), term('hidden-middle', 'garden', 'noindex, follow'), term('roses', 'hidden-middle'), term('empty', null)]));
    await execRun(db.insert(postTerms).values({ postId: 'p1', termId: 'roses' }));
    const xml = await sitemapXml('https://x.test');
    expect(xml).toContain('/category/garden<');
    expect(xml).toContain('/category/roses<');
    expect(xml).not.toContain('/category/hidden-middle<');
    expect(xml).not.toContain('/category/empty<');
  });

  it('splits into several files behind an index past the size limit', async () => {
    const index = await sitemapXml('https://x.test', undefined, 250);
    expect(index).toContain('<sitemapindex');
    expect(index!.match(/<loc>https:\/\/x\.test\/sitemap-\d\.xml<\/loc>/g)).toHaveLength(3);
    const parts = await Promise.all([1, 2, 3].map((n) => sitemapXml('https://x.test', n, 250)));
    const locs = parts.join('').match(/<loc>[^<]+<\/loc>/g)!;
    expect(new Set(locs).size).toBe(locs.length);
    expect(locs.filter((l) => l.includes('/post/bulk-'))).toHaveLength(TOTAL);
    expect(await sitemapXml('https://x.test', 4, 250)).toBeNull();
    expect((await fetch(`${baseUrl}/sitemap-9.xml`)).status).toBe(404);
  });
});
