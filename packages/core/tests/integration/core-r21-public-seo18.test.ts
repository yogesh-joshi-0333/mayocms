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

// Round-21 public/SEO: text sitemap, legacy editor discovery 410s,
// feed-level authors, head author meta + sitemap link.
describe('core r21 public seo18', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const get = (path: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r21-seo18-'));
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
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = '2026-12-20T10:00:00.000Z';
    await execRun(
      db.insert(users).values([
        { id: 'u-bea', username: 'bea', email: 'bea@s.test', passwordHash: 'x', displayName: 'Bea B', roleId: admin!.roleId, status: 'active', createdAt: now, updatedAt: now },
      ])
    );
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      postTypeSlug: 'post',
      title: `Title ${id}`,
      slug: id,
      contentBlocks: '[]',
      status: 'published' as const,
      authorId: 'u-bea',
      excerpt: `Excerpt ${id}`,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
      ...extra,
    });
    await execRun(
      db.insert(posts).values([
        row('open-post'),
        row('admin-post', { authorId: admin!.id }),
        row('members-post', { visibility: 'members' }),
        row('draft-post', { status: 'draft' }),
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

  it('serves the text sitemap with public addresses only', async () => {
    const res = await get('/sitemap.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    const lines = (await res.text()).trim().split('\n');
    expect(lines.every((l) => /^https?:\/\//.test(l))).toBe(true);
    expect(lines.some((l) => l.endsWith('/post/open-post'))).toBe(true);
    expect(lines.some((l) => l.includes('members-post'))).toBe(false);
    expect(lines.some((l) => l.includes('draft-post'))).toBe(false);
    expect(lines.some((l) => l.includes('/uploads/'))).toBe(false);
    expect((await get('/sitemap-1.txt')).status).toBe(200);
    expect((await get('/sitemap-99.txt')).status).toBe(404);
    expect((await get('/sitemap-0.txt')).status).toBe(404);
  });

  it('answers legacy editor discovery plainly with 410', async () => {
    for (const path of ['/rsd.xml', '/wlwmanifest.xml', '/wp-includes/wlwmanifest.xml']) {
      const res = await get(path);
      expect(res.status, path).toBe(410);
      expect(await res.text()).toContain('no desktop-editor endpoint');
    }
    const posted = await fetch(`${baseUrl}/rsd.xml`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(posted.status).toBe(410);
  });

  it('lists distinct feed authors at feed level, never emails', async () => {
    const json = (await (await get('/feed.json')).json()) as { authors: Array<{ name: string; url: string }> };
    expect(json.authors).toContainEqual(expect.objectContaining({ name: 'Bea B', url: expect.stringContaining('/author/bea') }));
    expect(JSON.stringify(json.authors)).not.toContain('@s.test');
    const atom = await (await get('/author/bea/feed.atom')).text();
    expect(atom).toContain('<author><name>Bea B</name><uri>');
    expect(atom).toContain('/author/bea</uri></author>');
    const siteAtom = await (await get('/feed.atom')).text();
    // Entry authors exist; no single feed-level author claims the whole site feed.
    expect(siteAtom.split('<entry>')[0]).not.toContain('<author>');
  });

  it('prints author meta and the sitemap link in the head', async () => {
    const html = await (await get('/post/open-post')).text();
    expect(html).toContain('<meta name="author" content="Bea B">');
    expect(html).toContain('<link rel="sitemap" type="application/xml" href="/sitemap.xml">');
  });
});
