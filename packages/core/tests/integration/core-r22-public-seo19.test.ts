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

// Round-22 public/SEO: JSON-LD entity graph, twitter url/domain + search
// link, auth-discovery well-known 404s, feed scope category.
describe('core r22 public seo19', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const get = (path: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r22-seo19-'));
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
      db.insert(terms).values([
        { id: 't-news', taxonomySlug: 'category', name: 'News & Views', slug: 'news', createdAt: now },
      ])
    );
    await execRun(
      db.insert(posts).values([
        {
          id: 'open-post',
          postTypeSlug: 'post',
          title: 'Open post',
          slug: 'open-post',
          contentBlocks: '[]',
          status: 'published' as const,
          authorId: admin!.id,
          excerpt: 'An open excerpt',
          publishedAt: now,
          createdAt: now,
          updatedAt: now,
        },
      ])
    );
    await execRun(db.insert(postTerms).values([{ postId: 'open-post', termId: 't-news' }]));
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

  it('answers auth discovery with a machine-readable 404, never a themed page', async () => {
    for (const path of [
      '/.well-known/openid-configuration',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/v1/mcp',
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type'), path).toContain('application/json');
      expect(res.headers.get('x-robots-tag'), path).toContain('noindex');
      const body = (await res.json()) as { error: string; error_description: string };
      expect(body.error).toBe('not_found');
      expect(body.error_description).toContain('no OAuth');
    }
    const posted = await fetch(`${baseUrl}/.well-known/openid-configuration`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(posted.status).toBe(405);
    expect(posted.headers.get('allow')).toContain('GET');
    // A well-known address core does not own still falls through to the site.
    expect((await get('/.well-known/assetlinks.json')).status).toBe(404);
    expect((await get('/.well-known/assetlinks.json')).headers.get('content-type')).not.toContain('application/json');
  });

  it('prints the entity graph, twitter url/domain and the search link in the head', async () => {
    const html = await (await get('/post/open-post')).text();
    expect(html).toContain('"@id":"');
    expect(html).toContain('#article"');
    expect(html).toContain('"isPartOf":{"@id":"');
    expect(html).toContain('#website"');
    expect(html).toContain('#organization"');
    expect(html).toMatch(/<meta name="twitter:url" content="https?:\/\/[^"]+\/post\/open-post">/);
    expect(html).toMatch(/<meta name="twitter:domain" content="[^"]+">/);
    expect(html).toContain('<link rel="search" href="/search"');
    const home = await (await get('/')).text();
    expect(home).toContain('#website"');
    expect(home).toContain('"publisher":{"@id":"');
  });

  it('names the archive as the feed category on term feeds only', async () => {
    const rss = await (await get('/category/news/feed.xml')).text();
    const channel = rss.split('<item>')[0]!;
    expect(channel).toContain('<category domain="');
    expect(channel).toContain('/category/news">News &#38; Views</category>');
    const atom = await (await get('/category/news/feed.atom')).text();
    const feedHead = atom.split('<entry>')[0]!;
    expect(feedHead).toContain('<category term="news" label="News &#38; Views"');
    const siteRss = await (await get('/feed.xml')).text();
    expect(siteRss.split('<item>')[0]).not.toContain('<category');
    const siteAtom = await (await get('/feed.atom')).text();
    expect(siteAtom.split('<entry>')[0]).not.toContain('<category');
  });
});
