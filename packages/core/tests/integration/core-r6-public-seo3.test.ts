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

describe('public discovery, oEmbed, feed limit and privacy headers', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r6-seo-'));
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
      body: JSON.stringify({ siteTitle: 'Ann & Bo', adminUsername: 'admin', adminEmail: 'a@r6.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date().toISOString();
    const future = new Date(Date.now() + 86400000).toISOString();
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      postTypeSlug: 'post',
      title: `Post ${id}`,
      slug: id,
      contentBlocks: '[]',
      status: 'published' as const,
      authorId: admin!.id,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
      ...extra,
    });
    await execRun(
      db.insert(posts).values([
        row('r6-open-news', { title: 'Open news' }),
        row('r6-second'),
        row('r6-about', { postTypeSlug: 'page', title: 'About us' }),
        row('r6-drafted', { status: 'draft' }),
        row('r6-members', { visibility: 'members' }),
        row('r6-password', { visibility: 'password' }),
        row('r6-tomorrow', { publishedAt: future }),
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

  it('serves OpenSearch, manifest, humans.txt and the sitemap stylesheet', async () => {
    const search = await fetch(`${baseUrl}/opensearch.xml`);
    expect(search.status).toBe(200);
    expect(search.headers.get('content-type')).toContain('opensearchdescription');
    expect(await search.text()).toContain('/search?q={searchTerms}');

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as { name: string; icons: unknown[]; theme_color: string };
    expect(manifest.name).toContain('Ann');
    expect(manifest.icons.length).toBeGreaterThan(0);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{3,6}$/);

    expect(await (await fetch(`${baseUrl}/humans.txt`)).text()).toContain('/sitemap.xml');
    const xsl = await fetch(`${baseUrl}/sitemap.xsl`);
    expect(xsl.status).toBe(200);
    expect(await xsl.text()).toContain('xsl:stylesheet');
    expect(await (await fetch(`${baseUrl}/sitemap.xml`)).text()).toContain('xml-stylesheet');
  });

  it('describes public posts and pages through oEmbed, in JSON and XML', async () => {
    const post = await fetch(`${baseUrl}/oembed?url=${encodeURIComponent(`${baseUrl}/post/r6-open-news`)}`);
    expect(post.status).toBe(200);
    expect(post.headers.get('content-type')).toContain('application/json+oembed');
    const body = (await post.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ type: 'link', version: '1.0', title: 'Open news', provider_name: 'Ann & Bo' });
    expect(String(body.author_url)).toContain('/author/admin');

    const page = await fetch(`${baseUrl}/wp-json/oembed/1.0/embed?url=${encodeURIComponent(`${baseUrl}/r6-about`)}&format=xml`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>About us</title>');
  });

  it('hides draft, members, password, future and foreign addresses alike', async () => {
    for (const path of ['/post/r6-drafted', '/post/r6-members', '/post/r6-password', '/post/r6-tomorrow', '/post/nope']) {
      const res = await fetch(`${baseUrl}/oembed?url=${encodeURIComponent(baseUrl + path)}`);
      expect(res.status, path).toBe(404);
    }
    const foreign = await fetch(`${baseUrl}/oembed?url=${encodeURIComponent('https://other.example/post/r6-open-news')}`);
    expect(foreign.status).toBe(404);
    const badFormat = await fetch(`${baseUrl}/oembed?url=${encodeURIComponent(`${baseUrl}/post/r6-open-news`)}&format=yaml`);
    expect(badFormat.status).toBe(501);
  });

  it('honours a feed limit and refuses a junk one', async () => {
    const one = await (await fetch(`${baseUrl}/feed.xml?limit=1`)).text();
    expect((one.match(/<item>/g) ?? []).length).toBe(1);
    const many = await (await fetch(`${baseUrl}/feed.json?limit=50`)).json() as { items: unknown[] };
    expect(many.items.length).toBeGreaterThan(1);
    expect((await fetch(`${baseUrl}/feed.xml?limit=0`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/feed.xml?limit=lots`)).status).toBe(400);
  });

  it('sends privacy headers and keeps search out of indexes', async () => {
    const home = await fetch(`${baseUrl}/`);
    expect(home.headers.get('permissions-policy')).toContain('camera=()');
    expect(home.headers.get('permissions-policy')).toContain('interest-cohort=()');
    const html = await home.text();
    expect(html).toContain('/opensearch.xml');
    expect(html).toContain('/manifest.webmanifest');
    expect(html).toContain('application/json+oembed');
    const search = await fetch(`${baseUrl}/search?q=news`);
    expect(search.headers.get('x-robots-tag')).toContain('noindex');
    expect(await (await fetch(`${baseUrl}/robots.txt`)).text()).toContain('Disallow: /oembed');
  });
});
