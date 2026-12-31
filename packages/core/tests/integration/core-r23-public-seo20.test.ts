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

// Round-23 public/SEO: caldav/carddav/jmap discovery 404s, feed dates read
// as UTC, head format-detection + SearchAction EntryPoint.
describe('core r23 public seo20', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const get = (path: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r23-seo20-'));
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
      body: JSON.stringify({ siteTitle: 'Example', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    // A row whose dates carry the database-default shape (UTC, no zone).
    await execRun(
      db.insert(posts).values([
        {
          id: 'dated-post',
          postTypeSlug: 'post',
          title: 'Dated post',
          slug: 'dated-post',
          contentBlocks: '[]',
          status: 'published' as const,
          authorId: admin!.id,
          excerpt: 'An excerpt',
          publishedAt: '2026-12-25 10:00:00',
          createdAt: '2026-12-25 10:00:00',
          updatedAt: '2026-12-26 11:30:00',
        },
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

  it('answers caldav, carddav and jmap discovery with a machine-readable 404', async () => {
    for (const path of ['/.well-known/caldav', '/.well-known/carddav', '/.well-known/jmap']) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type'), path).toContain('application/json');
      expect(res.headers.get('x-robots-tag'), path).toContain('noindex');
      const body = (await res.json()) as { error: string; error_description: string };
      expect(body.error).toBe('not_found');
      expect(body.error_description).toContain('no calendar, contacts or mail service');
    }
    // A DAV client probes with PROPFIND, not GET: still a plain 404, no page.
    const probed = await fetch(`${baseUrl}/.well-known/caldav`, { method: 'PROPFIND' });
    expect(probed.status).toBe(404);
    expect(probed.headers.get('content-type')).toContain('application/json');
    // A well-known address core does not own still falls through to the site.
    const other = await get('/.well-known/assetlinks.json');
    expect(other.status).toBe(404);
    expect(other.headers.get('content-type')).not.toContain('application/json');
  });

  it('reads feed dates without a zone as UTC in every format', async () => {
    const json = (await (await get('/feed.json')).json()) as { items: Array<{ id: string; date_published: string; date_modified: string }> };
    const item = json.items.find((i) => i.id.endsWith('/post/dated-post'));
    expect(item?.date_published).toBe('2026-12-25T10:00:00.000Z');
    expect(item?.date_modified).toBe('2026-12-26T11:30:00.000Z');
    const rss = await (await get('/feed.xml')).text();
    expect(rss).toContain('<pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate>');
    const atom = await (await get('/feed.atom')).text();
    expect(atom).toContain('<published>2026-12-25T10:00:00.000Z</published>');
  });

  it('keeps phone-number auto-linking off and names the search EntryPoint in the head', async () => {
    const home = await (await get('/')).text();
    expect(home).toContain('<meta name="format-detection" content="telephone=no">');
    expect(home).toContain('"@type":"EntryPoint"');
    expect(home).toContain('"urlTemplate":"');
    expect(home).toContain('/search?q={search_term_string}"');
    const post = await (await get('/post/dated-post')).text();
    expect(post).toContain('<meta name="format-detection" content="telephone=no">');
    expect(post).toContain('"datePublished":"2026-12-25T10:00:00.000Z"');
  });
});
