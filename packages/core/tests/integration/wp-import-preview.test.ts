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

const item = (type: string, slug: string, link: string) =>
  `<item><title>${slug}</title><link>${link}</link><wp:post_type>${type}</wp:post_type><wp:status>publish</wp:status><wp:post_name>${slug}</wp:post_name><content:encoded><![CDATA[<p>Hello</p>]]></content:encoded></item>`;
const WXR = `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>
<wp:category><wp:category_nicename>news</wp:category_nicename><wp:cat_name>News</wp:cat_name></wp:category>
${item('post', 'first-news', 'https://old.example/2024/01/first-news/')}
${item('page', 'company', 'https://old.example/company/')}
${item('page', 'about', 'https://old.example/about/')}
${item('attachment', 'photo', 'https://old.example/photo/')}
${item('nav_menu_item', 'menu', 'https://old.example/?p=9')}
</channel></rss>`;

describe('WordPress import preview and redirects', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const importFile = async (fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('file', new Blob([WXR], { type: 'text/xml' }), 'site.xml');
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const res = await fetch(`${baseUrl}/api/v1/tools/import`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    return ((await res.json()) as { data: Record<string, unknown> }).data;
  };
  const posts = async () => ((await (await fetch(`${baseUrl}/api/v1/content/post`, { headers: { Cookie: cookie } })).json()) as { data: { items: unknown[] } }).data.items.length;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wxr-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', { siteTitle: 'W', adminUsername: 'admin', adminEmail: 'a@w.test', adminPassword: 'Password123' });
    cookie = ((await post('/api/v1/auth/login', { email: 'a@w.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('counts what an import would do without writing anything', async () => {
    const before = await posts();
    expect(await importFile({ preview: 'true' })).toMatchObject({ preview: true, importedPosts: 1, importedPages: 2, importedTerms: 1, redirects: 1, renamed: 1, skipped: 2, skippedTypes: { attachment: 1, nav_menu_item: 1 } });
    expect(await posts()).toBe(before);
  });

  it('imports and redirects the old address to the new one', async () => {
    expect(await importFile()).toMatchObject({ preview: false, importedPosts: 1, importedPages: 2, redirects: 1, renamed: 1 });
    const old = await fetch(`${baseUrl}/2024/01/first-news/`, { redirect: 'manual' });
    expect(old.status).toBe(301);
    expect(old.headers.get('location')).toBe('/post/first-news');
    // The page that already lived at /about is not hidden by the imported one.
    expect((await fetch(`${baseUrl}/about`, { redirect: 'manual' })).status).toBe(200);
    expect((await fetch(`${baseUrl}/company`, { redirect: 'manual' })).status).toBe(200);
  });
  it('re-importing the same file skips unchanged items instead of duplicating them', async () => {
    const before = await posts();
    const again = await importFile();
    expect(again).toMatchObject({ importedPosts: 0, importedPages: 0, renamed: 0 });
    expect((again.skippedTypes as Record<string, number>)['already-imported']).toBe(3);
    expect(await posts()).toBe(before);
  });

  it('says in plain words when the file is wrong or cut off (400, not 500)', async () => {
    const send = async (text: string, name: string) => {
      const form = new FormData();
      form.append('file', new Blob([text], { type: 'text/plain' }), name);
      const res = await fetch(`${baseUrl}/api/v1/tools/import`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
      return { status: res.status, message: ((await res.json()) as { error?: { message: string } }).error?.message ?? '' };
    };
    const txt = await send('just some words', 'notes.txt');
    expect(txt.status).toBe(400);
    expect(txt.message).toContain('not a WordPress export');
    const cutXml = await send(WXR.slice(0, WXR.length - 40), 'cut.xml');
    expect(cutXml.status).toBe(400);
    expect(cutXml.message).toContain('damaged');
    const cutJson = await send('{\n"data": {\n"posts": [\n{"a":', 'cut.json');
    expect(cutJson.status).toBe(400);
    expect(cutJson.message).toContain('damaged near line');
  });
});
