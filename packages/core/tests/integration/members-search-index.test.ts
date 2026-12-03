import { it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { syncPostToFts } from '../../src/server/services/content/search-service.js';
import { describeSqliteOnly } from '../helpers/dialect.js';

// SQLite only: checks the FTS5 index table directly (PostgreSQL/MySQL search is covered by their smoke suites).
describeSqliteOnly('search never indexes or returns members-only posts', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-members-fts-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Fts',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('syncPostToFts skips posts whose visibility is missing', () => {
    const sqlite = getDatabase(process.env.DATABASE_PATH!).sqlite!;
    syncPostToFts(sqlite, {
      id: 'no-visibility',
      postTypeSlug: 'post',
      slug: 'no-visibility',
      title: 'Unknownvis',
      excerpt: null,
      contentBlocks: '[]',
      status: 'published',
    });
    const row = sqlite.prepare('SELECT count(*) AS c FROM posts_fts WHERE post_id = ?').get('no-visibility') as { c: number };
    expect(row.c).toBe(0);
  });

  it('GET /api/v1/search drops members-only posts even when an old FTS row exists', async () => {
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Hushword insider',
      slug: 'hushword',
      status: 'published',
      visibility: 'members',
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;
    // Simulate a row indexed by an older build.
    getDatabase(process.env.DATABASE_PATH!).sqlite!
      .prepare('INSERT INTO posts_fts (post_id, post_type, slug, title, excerpt, content_text) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 'post', 'hushword', 'Hushword insider', '', '');
    const res = (await (await fetch(`${baseUrl}/api/v1/search?q=Hushword`)).json()) as { data: { items: unknown[] } };
    expect(res.data.items).toEqual([]);
  });
});
