import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { searchPublishedPosts } from '../../src/server/services/content/public-content-service.js';

// Words the search index cannot answer (a part of a word) are looked up in the text. That read only the 200 newest
// posts whose stored blocks held the word, so an older post and every later page were missing.
describe('search inside words reaches every post', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-search-text-'));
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
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const row = (slug: string, text: string, at: number, title = slug) => ({
      id: `id-${slug}`, postTypeSlug: 'post', title, slug, status: 'published' as const, authorId: admin!.id, excerpt: null,
      contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text }] }]),
      publishedAt: new Date(at).toISOString(), createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(),
    });
    const newest = Date.UTC(2026, 5, 1);
    await execRun(db.insert(posts).values([
      row('oldest', 'An old xparagraphy xgardeny text', Date.UTC(2020, 0, 1)),
      ...Array.from({ length: 205 }, (_, i) => row(`n${i}`, 'Some xgardeny words', newest - i * 60_000)),
      ...Array.from({ length: 3 }, (_, i) => row(`whole${i}`, 'Seen from the lighthouse', Date.UTC(2021, 0, i + 1))),
      ...Array.from({ length: 6 }, (_, i) => row(`part${i}`, 'Seen from the xlighthousey', Date.UTC(2022, 0, i + 1))),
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

  it('finds an old post behind 200 newer ones that only hold the word as a block name', async () => {
    expect((await searchPublishedPosts('paragraph')).map((p) => p.slug)).toEqual(['oldest']);
  });

  it('shows the last page of a long result', async () => {
    const last = await searchPublishedPosts('garden', { limit: 10, offset: 200 });
    expect(last.map((p) => p.slug)).toEqual(['n200', 'n201', 'n202', 'n203', 'n204', 'oldest']);
  });

  it('does not start a second kind of search after the last page of whole-word hits', async () => {
    expect(await searchPublishedPosts('lighthouse')).toHaveLength(3);
    expect(await searchPublishedPosts('lighthouse', { limit: 10, offset: 3 })).toEqual([]);
  });

  it('gives the old post in the search feed too', async () => {
    expect(await (await fetch(`${baseUrl}/search/feed.xml?q=paragraph`)).text()).toContain('/post/oldest');
  });
});
