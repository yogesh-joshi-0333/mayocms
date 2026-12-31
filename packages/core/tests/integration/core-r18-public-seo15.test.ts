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

// Round 18 public/SEO: browserconfig tile, app/pinned head meta, og:image
// type/secure/updated, and feed comment pointers (wfw/slash/thr).
describe('r18 public seo15', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r18-seo-'));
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
      body: JSON.stringify({ siteTitle: 'R18 Site', adminUsername: 'admin', adminEmail: 'a@r18.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users, mediaAssets, comments } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date(Date.now() - 86_400_000).toISOString();
    await execRun(
      db.insert(mediaAssets).values({
        id: 'cover-r18',
        fileName: '2026/12/kite.webp',
        originalName: 'kite.webp',
        mimeType: 'image/webp',
        fileSize: 1,
        altText: 'A kite',
        uploadedBy: admin!.id,
        createdAt: now,
        variantsJson: '{}',
      })
    );
    await execRun(
      db.insert(posts).values({
        id: 'hello-r18',
        postTypeSlug: 'post',
        title: 'Hello tile meta',
        slug: 'hello-r18',
        contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: 'Body.' }] }]),
        status: 'published' as const,
        authorId: admin!.id,
        excerpt: 'A short hello',
        featuredImageId: 'cover-r18',
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    );
    await execRun(
      db.insert(comments).values([
        { id: 'c1-r18', postId: 'hello-r18', authorName: 'One', authorEmail: 'one@r18.test', content: 'First', status: 'approved' as const, createdAt: now },
        { id: 'c2-r18', postId: 'hello-r18', authorName: 'Two', authorEmail: 'two@r18.test', content: 'Second', status: 'approved' as const, createdAt: now },
        { id: 'c3-r18', postId: 'hello-r18', authorName: 'Three', authorEmail: 'three@r18.test', content: 'Waiting', status: 'pending' as const, createdAt: now },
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

  it('browserconfig.xml answers the tile logos and site colour, cacheable', async () => {
    const res = await fetch(`${baseUrl}/browserconfig.xml`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('xml');
    expect(res.headers.get('cache-control')).toContain('max-age=3600');
    const xml = await res.text();
    expect(xml).toContain('<square150x150logo src="');
    expect(xml).toContain('/favicon.svg');
    expect(xml).toContain('<TileColor>#2563eb</TileColor>');
  });

  it('post head carries app/pinned meta and og image type + updated time', async () => {
    const html = await (await fetch(`${baseUrl}/post/hello-r18`)).text();
    expect(html).toContain('name="application-name" content="R18 Site"');
    expect(html).toContain('name="mobile-web-app-capable" content="yes"');
    expect(html).toContain('name="apple-mobile-web-app-capable" content="yes"');
    expect(html).toContain('name="apple-mobile-web-app-title" content="R18 Site"');
    expect(html).toContain('name="apple-mobile-web-app-status-bar-style" content="default"');
    expect(html).toContain('name="msapplication-TileColor" content="#2563eb"');
    expect(html).toContain('name="msapplication-config" content="/browserconfig.xml"');
    expect(html).toContain('name="msapplication-starturl" content="/"');
    expect(html).toContain('property="og:image:type" content="image/webp"');
    expect(html).toContain('property="og:updated_time"');
    // The shared image here is http, so no invented https secure_url.
    expect(html).not.toContain('og:image:secure_url');
  });

  it('feeds point at the comments feed with the approved count only', async () => {
    const rss = await (await fetch(`${baseUrl}/feed.xml`)).text();
    expect(rss).toContain('xmlns:wfw="http://wellformedweb.org/CommentAPI/"');
    expect(rss).toContain('xmlns:slash="http://purl.org/rss/1.0/modules/slash/"');
    expect(rss).toContain('<wfw:commentRss>');
    expect(rss).toContain('/post/hello-r18/comments/feed.xml</wfw:commentRss>');
    expect(rss).toContain('<slash:comments>2</slash:comments>');

    const atom = await (await fetch(`${baseUrl}/feed.atom`)).text();
    expect(atom).toContain('xmlns:thr="http://purl.org/syndication/thread/1.0"');
    expect(atom).toContain('rel="replies"');
    expect(atom).toContain('/post/hello-r18/comments/feed.atom');
    expect(atom).toContain('thr:count="2"');
  });
});
