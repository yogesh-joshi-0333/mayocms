import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Listings must cost the same number of queries for 2 posts as for 200.
const sqliteOnly = (process.env.DATABASE_CLIENT ?? 'sqlite') === 'sqlite';

describe.skipIf(!sqliteOnly)('listing queries', () => {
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
  /** The SQL statements prepared while `work` runs. */
  const statements = async (work: () => Promise<unknown>): Promise<string[]> => {
    const sqlite = getDatabase(process.env.DATABASE_PATH).sqlite!;
    const original = sqlite.prepare.bind(sqlite);
    const seen: string[] = [];
    sqlite.prepare = ((sql: string) => {
      seen.push(sql);
      return original(sql);
    }) as typeof sqlite.prepare;
    try {
      await work();
    } finally {
      sqlite.prepare = original as typeof sqlite.prepare;
    }
    return seen;
  };
  const plan = (sql: string) =>
    (getDatabase(process.env.DATABASE_PATH).sqlite!.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((r) => r.detail).join(' | ');

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-listing-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Q', adminUsername: 'admin', adminEmail: 'a@q.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@q.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const type = await send('POST', '/api/v1/schema/post-types', { slug: 'book', singularName: 'Book', pluralName: 'Books' });
    expect(type.status, await type.clone().text()).toBeLessThan(300);
    const typeData = ((await type.json()) as { data: { id?: string; postType?: { id: string } } }).data;
    const typeId = typeData.id ?? typeData.postType!.id;
    for (const field of [{ fieldKey: 'pages', fieldLabel: 'Pages', fieldType: 'number' }, { fieldKey: 'sequel', fieldLabel: 'Sequel', fieldType: 'relation' }]) {
      const added = await send('POST', `/api/v1/schema/post-types/${typeId}/fields`, field);
      expect(added.status, await added.clone().text()).toBeLessThan(300);
    }
    let previous = '';
    for (let n = 1; n <= 12; n++) {
      const res = await send('POST', '/api/v1/content/book', {
        title: `Book ${n}`,
        slug: `book-${n}`,
        status: 'published',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'A story about lighthouses.' }] }],
        customFields: { pages: n * 10, ...(previous ? { sequel: [previous] } : {}) },
      });
      expect(res.status, await res.clone().text()).toBe(201);
      const made = (await res.json()) as { data: { id?: string; post?: { id: string } } };
      previous = made.data.id ?? made.data.post!.id;
    }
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

  it('loads custom fields for a whole list at once, with the same values', async () => {
    const reads = (all: string[]) => all.filter((s) => /from "post_custom_fields"/i.test(s)).length;

    let body = '';
    const sitemap = await statements(async () => {
      body = await (await send('GET', '/sitemap.xml')).text();
    });
    expect(body).toContain('/book/book-12');
    expect(reads(sitemap)).toBeLessThanOrEqual(1);

    let items: Array<{ slug: string; customFields: Record<string, unknown> }> = [];
    const list = await statements(async () => {
      items = ((await (await send('GET', '/api/v1/content/book?limit=50')).json()) as { data: { items: typeof items } }).data.items;
    });
    expect(items).toHaveLength(12);
    expect(items.find((i) => i.slug === 'book-3')!.customFields).toMatchObject({ pages: 30 });
    expect(reads(list)).toBeLessThanOrEqual(1);
  });

  it('searching and saving do not count the whole search table', async () => {
    const all = await statements(async () => {
      expect((await send('GET', '/api/v1/search?q=lighthouses')).status).toBe(200);
      expect((await send('POST', '/api/v1/content/post', { title: 'Lamp', slug: 'lamp', status: 'published', contentBlocks: [] })).status).toBe(201);
    });
    expect(all.filter((s) => /count\(\*\).*posts_fts/i.test(s))).toEqual([]);
  });

  it('listing queries use the listing indexes', () => {
    expect(plan("SELECT id FROM posts WHERE post_type_slug = 'post' AND status = 'published' ORDER BY created_at DESC LIMIT 20")).toContain('idx_posts_type_status_created');
    expect(plan("SELECT id FROM posts WHERE post_type_slug = 'post' ORDER BY created_at DESC LIMIT 20")).toContain('idx_posts_type_created');
    expect(plan("SELECT id FROM posts WHERE status = 'published' ORDER BY is_sticky DESC, published_at DESC, created_at DESC LIMIT 20")).toContain('idx_posts_status_order');
    expect(plan("SELECT id FROM posts WHERE post_type_slug = 'post' AND status = 'published' ORDER BY is_sticky DESC, published_at DESC, created_at DESC LIMIT 20")).toContain('idx_posts_type_status_order');
  });
});
