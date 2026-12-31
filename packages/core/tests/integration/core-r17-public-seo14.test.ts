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

// Round 17 public/SEO: article section/tags + image alt in the head, sitemap image
// caption from alt text, and host-meta discovery.
describe('r17 public seo14', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r17-seo-'));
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
      body: JSON.stringify({ siteTitle: 'R17 Site', adminUsername: 'admin', adminEmail: 'a@r17.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users, terms, postTerms, mediaAssets } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date(Date.now() - 86_400_000).toISOString();
    await execRun(
      db.insert(mediaAssets).values({
        id: 'cover-r17',
        fileName: '2026/12/kite.webp',
        originalName: 'kite.webp',
        mimeType: 'image/webp',
        fileSize: 1,
        altText: 'A red kite & string',
        uploadedBy: admin!.id,
        createdAt: now,
        variantsJson: '{}',
      })
    );
    await execRun(
      db.insert(posts).values({
        id: 'hello-r17',
        postTypeSlug: 'post',
        title: 'Hello article meta',
        slug: 'hello-r17',
        contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: 'Body.' }] }]),
        status: 'published' as const,
        authorId: admin!.id,
        excerpt: 'A short hello',
        featuredImageId: 'cover-r17',
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    );
    await execRun(
      db.insert(terms).values([
        { id: 'cat-r17', taxonomySlug: 'category', name: 'Guides', slug: 'guides-r17', createdAt: now },
        { id: 'tag1-r17', taxonomySlug: 'post_tag', name: 'Mayo', slug: 'mayo-r17', createdAt: now },
        { id: 'tag2-r17', taxonomySlug: 'post_tag', name: 'SEO', slug: 'seo-r17', createdAt: now },
      ])
    );
    await execRun(
      db.insert(postTerms).values([
        { postId: 'hello-r17', termId: 'cat-r17' },
        { postId: 'hello-r17', termId: 'tag1-r17' },
        { postId: 'hello-r17', termId: 'tag2-r17' },
      ])
    );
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

  it('host-meta.json and host-meta answer the lrdd WebFinger template', async () => {
    const json = await fetch(`${baseUrl}/.well-known/host-meta.json`);
    expect(json.status).toBe(200);
    expect(json.headers.get('content-type')).toContain('application/jrd+json');
    const body = (await json.json()) as { links: Array<{ rel: string; template: string }> };
    expect(body.links).toHaveLength(1);
    expect(body.links[0]!.rel).toBe('lrdd');
    expect(body.links[0]!.template).toContain('/.well-known/webfinger?resource={uri}');

    const xrd = await fetch(`${baseUrl}/.well-known/host-meta`);
    expect(xrd.status).toBe(200);
    expect(xrd.headers.get('content-type')).toContain('application/xrd+xml');
    expect(await xrd.text()).toContain('rel="lrdd"');
  });

  it('sitemap image entry carries the alt text as its caption, escaped', async () => {
    const xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).toContain('<image:caption>A red kite &amp; string</image:caption>');
  });

  it('post head carries article section, tags and shared-image alt text', async () => {
    const html = await (await fetch(`${baseUrl}/post/hello-r17`)).text();
    expect(html).toContain('property="article:section" content="Guides"');
    expect(html).toContain('property="article:tag" content="Mayo"');
    expect(html).toContain('property="article:tag" content="SEO"');
    expect(html).toContain('property="og:image:alt" content="A red kite &amp; string"');
    expect(html).toContain('name="twitter:image:alt" content="A red kite &amp; string"');
  });
});
