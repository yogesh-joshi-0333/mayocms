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

describe('RSS feed', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify(body) });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-feed-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('/api/v1/setup/install', { siteTitle: 'Ann & Bo', adminUsername: 'admin', adminEmail: 'a@f.test', adminPassword: 'Password123' });
    cookie = ((await send('/api/v1/auth/login', { email: 'a@f.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    for (const post of [
      { title: 'Open <news>', slug: 'open-news', status: 'published', excerpt: 'Short & sweet' },
      { title: 'Only drafted', slug: 'only-drafted', status: 'draft' },
      { title: 'For members', slug: 'for-members', status: 'published', visibility: 'members' },
    ]) expect((await send('/api/v1/content/post', post)).status).toBe(201);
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

  it('lists public published posts only, safely escaped', async () => {
    const res = await fetch(`${baseUrl}/feed.xml`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/rss+xml');
    const xml = await res.text();
    expect(xml).toContain('<title>Ann &#38; Bo</title>');
    expect(xml).toContain('<title>Open &#60;news&#62;</title>');
    expect(xml).toContain('Short &#38; sweet');
    expect(xml).toContain('/post/open-news</link>');
    expect(xml).not.toContain('only-drafted');
    expect(xml).not.toContain('for-members');
    expect(await (await fetch(`${baseUrl}/`)).text()).toContain('href="/feed.xml"');
  });
  it('search finds a name with punctuation, and not the names of the stored blocks', async () => {
    const contentBlocks = [{ type: 'paragraph', content: [{ type: 'text', text: "Moss by Sean O'Brien" }] }];
    await send('/api/v1/content/post', { title: 'Moss notes', slug: 'moss-notes', status: 'published', contentBlocks });
    const page = async (query: string) => (await fetch(`${baseUrl}/search?q=${encodeURIComponent(query)}`)).text();
    const main = (html: string) => html.slice(html.indexOf('<main'), html.indexOf('</main>')).split('No matching posts')[0];
    expect(main(await page("o'brien moss"))).toContain('/post/moss-notes');
    for (const query of ['paragraph', '%']) expect(await page(query), query).toContain('No matching posts or pages were found.');
  });

  it('removes a post from feed, sitemap and search in the same request that trashes it', async () => {
    const created = await send('/api/v1/content/post', { title: 'Soon trashed zebrafish', slug: 'soon-trashed', status: 'published' });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { data: { id?: string; post?: { id: string } } };
    const id = (body.data.id ?? body.data.post?.id) as string;
    expect(await (await fetch(`${baseUrl}/feed.xml`)).text()).toContain('soon-trashed');
    expect(await (await fetch(`${baseUrl}/sitemap.xml`)).text()).toContain('soon-trashed');
    const patch = await fetch(`${baseUrl}/api/v1/content/post/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify({ status: 'trash' }) });
    expect(patch.status).toBe(200);
    expect(await (await fetch(`${baseUrl}/feed.xml`)).text()).not.toContain('soon-trashed');
    expect(await (await fetch(`${baseUrl}/sitemap.xml`)).text()).not.toContain('soon-trashed');
    expect(JSON.stringify(await (await fetch(`${baseUrl}/api/v1/search?q=zebrafish`)).json())).not.toContain('soon-trashed');
  });
});
