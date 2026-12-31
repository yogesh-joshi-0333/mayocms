import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// A WordPress client edits a post by reading content.raw and sending it back. Nothing may be lost.
type Block = { type: string; attrs?: Record<string, unknown>; content?: unknown[] };
type WpPost = { id: number; slug: string; status: string; title: { raw: string }; content: { raw: string; rendered: string }; excerpt: { raw: string }; featured_media: number; categories: number[]; sticky: boolean };

describe('WordPress API writes', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const wp = async (method: string, path: string, body?: unknown) => {
    const res = await send(method, `/wp-json/wp/v2${path}`, body);
    return { status: res.status, post: (await res.json()) as WpPost & { code?: string } };
  };
  const mayo = async (id: string) => ((await (await send('GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: { contentBlocks: Block[] } } }).data.post.contentBlocks;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wp-writes-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'W', adminUsername: 'admin', adminEmail: 'a@w.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@w.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('keeps headings, lists, links and images that a client sends', async () => {
    const created = await wp('POST', '/posts', {
      title: 'From a client',
      content: '<!-- wp:heading --><h2>Head one &amp; two</h2><!-- /wp:heading --><ul><li><a href="https://example.com/">link</a></li></ul><img src="/uploads/a.png" alt="A">',
    });
    expect(created.status).toBe(201);
    expect(created.post.content.rendered).toContain('<h2 id="head-one-two">Head one &amp; two</h2>'); // rendered headings carry anchor ids
    expect(created.post.content.rendered).not.toContain('&amp;amp;');
    expect(created.post.content.raw).toContain('<a href="https://example.com/">link</a>');
    expect(created.post.content.raw).toContain('<img src="/uploads/a.png" alt="A" />');
  });

  it('sending content back unchanged, or with a new title, changes no block', async () => {
    const blocks: Block[] = [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Kept' }] },
      { type: 'callout', attrs: { tone: 'info', text: 'Only Mayo can describe this' } },
      { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] },
    ];
    const made = await send('POST', '/api/v1/content/post', { title: 'Mayo made', slug: 'mayo-made', status: 'published', contentBlocks: blocks });
    expect(made.status).toBe(201);
    const { id } = ((await made.json()) as { data: { id?: string; post?: { id: string } } }).data.post!;
    const before = await mayo(id);

    const listed = (await (await send('GET', '/wp-json/wp/v2/posts?context=edit&slug=mayo-made')).json()) as WpPost[];
    const { id: wpId, content } = listed[0]!;
    expect(content.raw).toBe('<h2>Kept</h2>\n<!-- mayo:block 1 -->\n<p>Body</p>');

    // POST is the verb WordPress itself uses to update.
    const renamed = await wp('POST', `/posts/${wpId}`, { title: 'Renamed', content: content.raw });
    expect(renamed.status).toBe(200);
    expect(renamed.post.title.raw).toBe('Renamed');
    expect(await mayo(id)).toEqual(before);

    const edited = await wp('PUT', `/posts/${wpId}`, { content: `${content.raw}\n<p>Added</p>` });
    expect(edited.status).toBe(200);
    expect(await mayo(id)).toEqual([...before, { type: 'paragraph', content: [{ type: 'text', text: 'Added' }] }]);

    // Both changes can be undone.
    const revisions = (await (await send('GET', `/api/v1/content/post/${id}/revisions`)).json()) as { data: { items?: unknown[]; revisions?: unknown[] } };
    expect((revisions.data.items ?? revisions.data.revisions)!.length).toBe(2);
  });

  it('updates excerpt, slug, sticky, categories and featured image', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#345' } }).png().toBuffer();
    const media = await fetch(`${baseUrl}/wp-json/wp/v2/media`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie, 'Content-Type': 'image/png', 'Content-Disposition': 'attachment; filename="p.png"' },
      body: new Uint8Array(png),
    });
    expect(media.status).toBe(201);
    const mediaId = ((await media.json()) as { id: number }).id;
    const category = await send('POST', '/wp-json/wp/v2/categories', { name: 'News' });
    expect(category.status).toBe(201);
    const categoryId = ((await category.json()) as { id: number }).id;

    const first = await wp('POST', '/posts', { title: 'Taken slug', slug: 'taken' });
    const second = await wp('POST', '/posts', { title: 'Second', slug: 'taken' });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.post.slug).toBe('taken-2');

    const updated = await wp('POST', `/posts/${second.post.id}`, { excerpt: 'Short', slug: 'taken', sticky: true, categories: [categoryId], featured_media: mediaId });
    expect(updated.status).toBe(200);
    expect(updated.post).toMatchObject({ slug: 'taken-2', sticky: true, categories: [categoryId], featured_media: mediaId });
    expect(updated.post.excerpt.raw).toBe('Short');

    const cleared = await wp('POST', `/posts/${second.post.id}`, { categories: [], featured_media: 0, slug: 'My New Slug!' });
    expect(cleared.post).toMatchObject({ slug: 'my-new-slug', categories: [], featured_media: 0 });
    expect((await wp('POST', `/posts/${second.post.id}`, { featured_media: 999999 })).status).toBe(400);
  });
  it('dates follow WordPress: site time without a zone, and *_gmt in UTC', async () => {
    expect((await send('PATCH', '/api/v1/settings', { timezone: 'Asia/Kolkata' })).status).toBe(200);
    type Dates = { date: string; date_gmt: string; modified_gmt: string };
    const dates = async (body: Record<string, unknown>) => (await wp('POST', '/posts', { title: 'Dated', status: 'publish', ...body })).post as unknown as Dates;
    const expected = { date: '2025-02-01T10:00:00', date_gmt: '2025-02-01T04:30:00' };
    expect(await dates({ date: '2025-02-01T10:00:00' })).toMatchObject(expected);
    expect(await dates({ date_gmt: '2025-02-01T04:30:00' })).toMatchObject(expected);
    const zoned = await dates({ date: '2025-02-01T04:30:00Z' });
    expect(zoned).toMatchObject(expected);
    expect(zoned.modified_gmt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
  });

  it('DELETE moves a post to the trash; only force=true deletes it for good', async () => {
    const made = await wp('POST', '/posts', { title: 'Trash me', status: 'publish' });
    expect(made.status).toBe(201);
    const id = made.post.id;

    const trashed = await wp('DELETE', `/posts/${id}`);
    expect(trashed.status).toBe(200);
    expect(trashed.post.status).toBe('trash');
    expect(trashed.post.title.raw).toBe('Trash me');
    expect((await wp('GET', `/posts/${id}?context=edit`)).post.status).toBe('trash');

    const back = await wp('POST', `/posts/${id}`, { status: 'publish' });
    expect(back.status).toBe(422);
    expect(back.post.code).toBe('rest_invalid_transition');

    const again = await wp('DELETE', `/posts/${id}`);
    expect(again.status).toBe(410);
    expect(again.post.code).toBe('rest_already_trashed');

    const gone = await send('DELETE', `/wp-json/wp/v2/posts/${id}?force=true`);
    expect(gone.status).toBe(200);
    expect(((await gone.json()) as { deleted: boolean }).deleted).toBe(true);
    expect((await wp('GET', `/posts/${id}?context=edit`)).status).toBe(404);
  });
});
