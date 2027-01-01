import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { rawQuery } from '../helpers/dialect.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses in assertions
type Json = { success: boolean; data?: any; error?: { code: string; message: string } };

describe('generic import (tasks 76/77): CSV, Markdown, Ghost, model CSV', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (path: string, body: unknown, withCookie = true) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, ...(withCookie && cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-generic-import-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('/api/v1/setup/install', { siteTitle: 'G', adminUsername: 'admin', adminEmail: 'a@g.test', adminPassword: 'Password123' }, false);
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ email: 'a@g.test', password: 'Password123' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const csv = 'title,content,status,tags\nFirst Post,Hello world,published,news\nSecond Post,More words,draft,\n';

  it('imports every post of a file whose addresses end up alike, and none twice', async () => {
    const content = 'title,content,status\nHello!,One,draft\nHello?,Two,draft\nUndated,Three,scheduled';
    const first = await send('/api/v1/tools/import-generic', { format: 'csv', content });
    expect(first.json.data).toMatchObject({ imported: 3, skippedDuplicates: 0, errors: [] });
    const again = await send('/api/v1/tools/import-generic', { format: 'csv', content });
    expect(again.json.data).toMatchObject({ imported: 0, skippedDuplicates: 3 });
    const slugs = (await rawQuery("SELECT slug FROM posts WHERE slug IN ('hello','hello-2') ORDER BY slug")).map((r) => r.slug);
    expect(slugs).toEqual(['hello', 'hello-2']);
    // A scheduled post without a date waits as a draft; it must not go live at once.
    expect(await rawQuery("SELECT status, published_at FROM posts WHERE slug = 'undated'")).toEqual([{ status: 'draft', published_at: null }]);
  });

  it('a Ghost export of more than one run is carried on by sending it again, and no post is dropped in silence', async () => {
    const posts = Array.from({ length: 1003 }, (_, i) => ({ id: String(i), title: `Old ${i}`, slug: `old-${i}`, html: '<p>x</p>', status: 'draft' }));
    const body = { format: 'ghost', content: JSON.stringify({ db: [{ data: { posts } }] }) };
    expect((await send('/api/v1/tools/import-generic', { ...body, preview: true })).json.data).toMatchObject({ imported: 1003, remaining: 0 });
    expect((await send('/api/v1/tools/import-generic', body)).json.data).toMatchObject({ imported: 1000, remaining: 3 });
    expect((await send('/api/v1/tools/import-generic', body)).json.data).toMatchObject({ imported: 3, skippedDuplicates: 1000, remaining: 0 });
  }, 120_000);

  it('dry run writes nothing, real run imports, a repeat run skips duplicates (resume)', async () => {
    const preview = await send('/api/v1/tools/import-generic', { format: 'csv', content: csv, preview: true });
    expect(preview.status).toBe(200);
    expect(preview.json.data).toMatchObject({ imported: 2, preview: true, skippedDuplicates: 0 });

    const real = await send('/api/v1/tools/import-generic', { format: 'csv', content: csv });
    expect(real.json.data).toMatchObject({ imported: 2, preview: false, skippedDuplicates: 0 });

    const again = await send('/api/v1/tools/import-generic', { format: 'csv', content: csv });
    expect(again.json.data).toMatchObject({ imported: 0, skippedDuplicates: 2 });

    // rawQuery, not the SQLite handle: this suite also runs on PostgreSQL/MySQL.
    const rows = await rawQuery("SELECT slug, status FROM posts WHERE slug IN ('first-post','second-post') ORDER BY slug");
    expect(rows).toEqual([{ slug: 'first-post', status: 'published' }, { slug: 'second-post', status: 'draft' }]);
    const [term] = await rawQuery("SELECT name FROM terms WHERE taxonomy_slug = 'post_tag' AND slug = 'news'");
    expect(term?.name).toBe('news');
  });

  it('imports Markdown and Ghost by content detection, refuses WXR and anonymous calls', async () => {
    const md = await send('/api/v1/tools/import-generic', { content: '---\ntitle: MD Post\n---\n\nBody **here**.' });
    expect(md.json.data).toMatchObject({ imported: 1, format: 'markdown' });

    const rss = await send('/api/v1/tools/import-generic', {
      content: '<?xml version="1.0"?><rss version="2.0"><channel><item><title>RSS Post</title><link>https://old.example/rss-post/</link><description>Feed body</description></item></channel></rss>',
    });
    expect(rss.json.data).toMatchObject({ imported: 1, format: 'rss' });

    const imported = await rawQuery("SELECT slug, status FROM posts WHERE slug IN ('md-post','rss-post') ORDER BY slug");
    expect(imported).toEqual([{ slug: 'md-post', status: 'draft' }, { slug: 'rss-post', status: 'draft' }]);

    const ghost = await send('/api/v1/tools/import-generic', {
      content: JSON.stringify({ db: [{ data: { posts: [
        { id: '1', title: 'Ghosty', slug: 'ghosty', html: '<p>Boo</p>', status: 'published', visibility: 'public' },
        { id: '2', title: 'Ghost Members', slug: 'ghost-members', html: '<p>Members only</p>', status: 'published', visibility: 'members' },
        { id: '3', title: 'Ghost Paid', slug: 'ghost-paid', html: '<p>Paid only</p>', status: 'published', visibility: 'paid' },
      ] } }] }),
    });
    expect(ghost.json.data).toMatchObject({ imported: 3, format: 'ghost' });
    const ghostRows = await rawQuery(
      "SELECT slug, visibility FROM posts WHERE slug IN ('ghosty','ghost-members','ghost-paid') ORDER BY slug"
    );
    expect(ghostRows).toEqual([
      { slug: 'ghost-members', visibility: 'members' },
      { slug: 'ghost-paid', visibility: 'members' },
      { slug: 'ghosty', visibility: 'public' },
    ]);

    const wxr = await send('/api/v1/tools/import-generic', { content: '<rss xmlns:wp="http://wordpress.org/export/1.2/"></rss>' });
    expect(wxr.status).toBe(400);

    const anon = await send('/api/v1/tools/import-generic', { format: 'csv', content: csv }, false);
    expect([401, 403]).toContain(anon.status);
  });

  it('a single upload honours the format field (posts.txt as CSV)', async () => {
    const form = new FormData();
    form.append('file', new Blob(['title,content,status\nTxt Csv Post,Body,draft\n'], { type: 'text/plain' }), 'posts.txt');
    form.append('format', 'csv');
    const res = await fetch(`${base}/api/v1/tools/import-generic`, {
      method: 'POST',
      headers: { Origin: base, Cookie: cookie },
      body: form,
    });
    const json = (await res.json()) as Json;
    expect(res.status).toBe(200);
    expect(json.data).toMatchObject({ format: 'csv', imported: 1 });
    // Without the format field the same file is not recognised.
    const bare = new FormData();
    bare.append('file', new Blob(['title,content,status\nTxt Csv Two,Body,draft\n'], { type: 'text/plain' }), 'posts.txt');
    const bareRes = await fetch(`${base}/api/v1/tools/import-generic`, {
      method: 'POST',
      headers: { Origin: base, Cookie: cookie },
      body: bare,
    });
    expect(bareRes.status).toBe(400);
  });

  it('imports CSV rows into a model with typed coercion and per-row errors', async () => {
    const made = await send('/api/v1/schema/models', {
      slug: 'book', label: 'Book',
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true },
        { name: 'pages', label: 'Pages', type: 'number' },
        { name: 'in_print', label: 'In print', type: 'boolean' },
      ],
    });
    expect(made.status).toBe(201);

    const modelCsv = 'title,pages,in_print,unknown_col\nDune,412,yes,x\nBad Pages,many,no,x\n';
    const preview = await send('/api/v1/tools/import-generic', { format: 'csv', model: 'book', content: modelCsv, preview: true });
    expect(preview.json.data).toMatchObject({ imported: 1, preview: true, unknownColumns: ['unknown_col'] });
    expect(preview.json.data.errors).toHaveLength(1);

    const real = await send('/api/v1/tools/import-generic', { format: 'csv', model: 'book', content: modelCsv });
    expect(real.json.data.imported).toBe(1);

    const list = await fetch(`${base}/api/v1/models/book`, { headers: { Cookie: cookie } });
    const items = ((await list.json()) as Json).data.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: 'Dune', pages: 412 });
  });
});
