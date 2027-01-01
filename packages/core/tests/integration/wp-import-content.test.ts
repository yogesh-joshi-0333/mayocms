import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { importWxrXml } from '../../src/server/services/importer/wxr-importer.js';
import { fetchPicture } from '../../src/server/services/importer/wxr-content.js';

const OLD = 'https://old.example';
const UP = `${OLD}/wp-content/uploads/2024`;
const item = (id: number, type: string, slug: string, body: string, extra = '') =>
  `<item><title>${slug}</title><link>${OLD}/2024/01/${slug}/</link><wp:post_id>${id}</wp:post_id><wp:post_type>${type}</wp:post_type><wp:status>publish</wp:status><wp:post_name>${slug}</wp:post_name>${extra}<content:encoded><![CDATA[${body}]]></content:encoded></item>`;
const file = (items: string) =>
  `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel><link>${OLD}</link>${items}</channel></rss>`;
const picture = (id: number, name: string) =>
  item(id, 'attachment', name, '', `<wp:attachment_url>${UP}/${name}.png</wp:attachment_url><wp:postmeta><wp:meta_key>_wp_attachment_image_alt</wp:meta_key><wp:meta_value>${name} alt</wp:meta_value></wp:postmeta>`);

describe('WordPress import: tags, pictures, galleries, links, and a site that stays awake', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  let userId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const handle = () => getDatabase(process.env.DATABASE_PATH!);
  const upload = (xml: string, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('file', new Blob([xml], { type: 'text/xml' }), 'site.xml');
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return fetch(`${base}/api/v1/tools/import`, { method: 'POST', headers: { Origin: base, Cookie: cookie }, body: form });
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wxr-content-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', { siteTitle: 'W', adminUsername: 'admin', adminEmail: 'a@w.test', adminPassword: 'Password123' });
    cookie = ((await post('/api/v1/auth/login', { email: 'a@w.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    userId = ((await (await fetch(`${base}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json()) as { data: { user: { id: string } } }).data.user.id;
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

  it('brings everything along and names what it could not', async () => {
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#c00' } }).png().toBuffer();
    const asked: string[] = [];
    const xml = file(
      item(1, 'post', 'bread', [
        `<p>See <a href="${OLD}/2024/01/later/#oven">later</a>, <a href="http://www.old.example/?p=2">by id</a>, <a href="${OLD}/lost/">lost</a> and <a href="https://other.example/x">other</a>.</p>`,
        `[caption id="a" width="40"]<img src="${UP}/one.png" alt="One" />[/caption]`,
        `<p>Inside <img src="${UP}/gone.png" alt="Gone"></p>`,
        `<p><img src="https://cdn.example/far.png" alt="Far"></p>`,
        '<p>[gallery ids="11,12"]</p>',
        '<p>[contact-form-7 id="5"]</p>',
      ].join('\n\n'), `<category domain="post_tag" nicename="wheat"><![CDATA[Whole Wheat]]></category><wp:postmeta><wp:meta_key>_thumbnail_id</wp:meta_key><wp:meta_value>12</wp:meta_value></wp:postmeta>`) +
      item(2, 'post', 'later', '<p>Later</p>') + picture(11, 'one') + picture(12, 'two')
    );
    const { db, sqlite } = handle();
    const report = await importWxrXml(db, xml, userId, {
      sqlite,
      redirects: true,
      pictures: true,
      fetchPicture: async (url) => {
        asked.push(url);
        if (url.includes('gone')) throw new Error('the old site answered 404');
        return png;
      },
    });
    expect(report).toMatchObject({ importedPosts: 2, importedTerms: 1, pictures: 2, oldLinks: 1, shortcodes: { 'contact-form-7': 1 }, errors: [] });
    expect(report.picturesFailed).toEqual([{ url: `${UP}/gone.png`, error: 'the old site answered 404' }]);
    expect(asked.sort()).toEqual([`${UP}/gone.png`, `${UP}/one.png`, `${UP}/two.png`]); // each once, and not the other website's

    const html = await (await fetch(`${base}/post/bread`)).text();
    const text = html.slice(html.indexOf('See '));
    expect(text).toContain('href="/post/later#oven"');
    expect(text).toContain('href="/post/later"');
    expect(text).toContain('https://other.example/x');
    expect(text).not.toContain('[gallery');
    expect(text).not.toContain('[caption');
    expect(html).not.toContain(`${UP}/one.png`);
    expect(html).toContain('two alt');
    expect(html).toContain('https://cdn.example/far.png');
    const tag = await fetch(`${base}/tag/wheat`);
    expect(tag.status).toBe(200);
    expect(await tag.text()).toContain('bread');
    // Through the query builder, so it also runs on PostgreSQL and MySQL (there is no `sqlite` handle there).
    const { db: conn } = handle();
    const { posts } = schemaFor(conn);
    const row = await execGet(conn.select({ id: posts.featuredImageId }).from(posts).where(eq(posts.slug, 'bread')));
    expect(row?.id).toBeTruthy();
  });

  it('never reads pictures from a private address', async () => {
    await expect(fetchPicture(`${base}/uploads/x.png`)).rejects.toThrow(/SSRF blocked/);
    await expect(fetchPicture('file:///etc/passwd')).rejects.toThrow(/not a web address/);
  });

  it('answers visitors during a long import, shows how far it is, and refuses a second one', async () => {
    const many = file(Array.from({ length: 400 }, (_, i) => item(1000 + i, 'post', `long-${i}`, '<p>Text</p>'.repeat(20))).join(''));
    let finished = false;
    const running = upload(many).then((r) => ((finished = true), r));
    let answered = 0;
    let slowest = 0;
    let half = false;
    let second = 0;
    while (!finished) {
      const start = performance.now();
      const state = ((await (await fetch(`${base}/api/v1/tools/import/status`, { headers: { Cookie: cookie } })).json()) as { data: { running: boolean; done: number; total: number } }).data;
      slowest = Math.max(slowest, performance.now() - start);
      if (finished) break;
      answered += 1;
      if (state.running && state.done > 0 && state.done < state.total) half = true;
      if (state.running && !second) second = (await upload(file(''))).status;
    }
    expect((await running).status).toBe(200);
    expect(answered).toBeGreaterThan(3); // it was one long freeze before
    expect(half).toBe(true);
    expect(second).toBe(409);
    expect(slowest).toBeLessThan(5_000);
  }, 120_000);

  it('keeps a scheduled post without a date as a draft', async () => {
    const xml = file(item(911, 'post', 'no-date-yet', '<p>Later</p>', '<wp:post_date>0000-00-00 00:00:00</wp:post_date>').replace('<wp:status>publish', '<wp:status>future'));
    const { db } = handle();
    await importWxrXml(db, xml, userId, {});
    const { posts } = schemaFor(db);
    expect(await execGet(db.select({ status: posts.status, publishedAt: posts.publishedAt }).from(posts).where(eq(posts.slug, 'no-date-yet')))).toEqual({ status: 'draft', publishedAt: null });
  });

  it('copies attachments no post points at into the library, with their alt text', async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#0c0' } }).png().toBuffer();
    const xml = file(item(21, 'post', 'plain-post', '<p>No pictures here.</p>') + picture(22, 'orphan'));
    const { db, sqlite } = handle();
    const report = await importWxrXml(db, xml, userId, {
      sqlite,
      pictures: true,
      fetchPicture: async () => png,
    });
    expect(report).toMatchObject({ importedPosts: 1, pictures: 1, picturesFailed: [] });
    const { mediaAssets } = schemaFor(db);
    const row = await execGet(db.select({ altText: mediaAssets.altText }).from(mediaAssets).where(eq(mediaAssets.altText, 'orphan alt')));
    expect(row?.altText).toBe('orphan alt');

    // Resuming the same file must not copy the picture a second time:
    // no new fetch, no duplicate asset, nothing new counted.
    let fetches = 0;
    const again = await importWxrXml(db, xml, userId, {
      sqlite,
      pictures: true,
      fetchPicture: async () => { fetches += 1; return png; },
    });
    expect(again).toMatchObject({ importedPosts: 0, pictures: 0, picturesFailed: [] });
    expect(fetches).toBe(0);
    const rows = await db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.altText, 'orphan alt'));
    expect(rows).toHaveLength(1);
  });
});
