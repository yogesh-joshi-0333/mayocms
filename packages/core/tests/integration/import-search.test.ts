import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { onSqlite } from '../helpers/dialect.js';

// Scan B15: posts brought in by an import never reached the search index, so once the index held
// anything (it is only filled from the posts table while it is empty) they could not be found.
const WXR = `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>
<item><title>Zebrafinch notes</title><link>https://old.example/zebrafinch/</link><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>zebrafinch-notes</wp:post_name><content:encoded><![CDATA[<p>All about birds.</p>]]></content:encoded></item>
<item><title>Zebrafinch draft</title><link>https://old.example/zebrafinch-draft/</link><wp:post_type>post</wp:post_type><wp:status>draft</wp:status><wp:post_name>zebrafinch-draft</wp:post_name><content:encoded><![CDATA[<p>Not yet.</p>]]></content:encoded></item>
</channel></rss>`;

const JSON_EXPORT = JSON.stringify({
  format: 'mayo-export-v1',
  data: {
    posts: [
      {
        id: 'old-1',
        postTypeSlug: 'post',
        title: 'Quokkaland trip',
        slug: 'quokkaland-trip',
        contentBlocks: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Island visit.' }] }] }),
        authorId: 'old-author',
        status: 'published',
        visibility: 'public',
        publishedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  },
});

describe.skipIf(!onSqlite)('imported posts can be searched (scan B15)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const importContent = async (content: string, name: string, type: string) => {
    const form = new FormData();
    form.append('file', new Blob([content], { type }), name);
    const res = await fetch(`${baseUrl}/api/v1/tools/import`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: Record<string, unknown> }).data;
  };
  const search = async (q: string) =>
    ((await (await fetch(`${baseUrl}/api/v1/search?q=${encodeURIComponent(q)}`)).json()) as { data: { items: Array<{ slug: string }> } }).data.items.map((i) => i.slug);

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-import-search-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown, extra: Record<string, string> = {}) =>
      fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...extra }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', { siteTitle: 'S', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' });
    cookie = ((await post('/api/v1/auth/login', { email: 'a@s.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    // A site in use: the search index already holds a post, so it is not refilled from scratch.
    const created = await post('/api/v1/content/post', { title: 'Existing harbour post', status: 'published', contentBlocks: [] }, { Cookie: cookie });
    expect(created.status).toBe(201);
    expect(await search('harbour')).toHaveLength(1);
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

  it('finds published posts from a WordPress import, not its drafts', async () => {
    expect(await importContent(WXR, 'site.xml', 'text/xml')).toMatchObject({ importedPosts: 2 });
    expect(await search('zebrafinch')).toEqual(['zebrafinch-notes']);
  });

  it('finds posts from a Mayo JSON import', async () => {
    expect(await importContent(JSON_EXPORT, 'site.json', 'application/json')).toMatchObject({ importedPosts: 1 });
    expect(await search('quokkaland')).toEqual(['quokkaland-trip']);
  });
});
