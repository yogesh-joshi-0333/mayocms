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

// Round 14 content/editor11: default category, term search/count, comment author URL.
describe('core r14 content/editor11', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  type Json = { data: Record<string, never> & { items: Array<Record<string, unknown>>; term: { id: string }; post: { id: string }; defaultCategoryId?: string } };
  const json = async (res: Response) => (await res.json()) as Json;

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r14-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'R14', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    }, false);
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    expect(cookie).not.toBe('');
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const terms = async (qs = '') => (await json(await send('GET', `/api/v1/taxonomies/category/terms${qs}`))).data.items as Array<Record<string, unknown>>;
  const makeTerm = async (name: string) =>
    (await json(await send('POST', '/api/v1/taxonomies/category/terms', { name }))).data.term.id as string;

  it('default category: protected, validated, and given to new posts with no category', async () => {
    const uncat = (await terms()).find((t) => t.slug === 'uncategorized');
    expect(uncat).toBeTruthy();
    // Seeded fallback default cannot be deleted before any setting is chosen.
    expect((await send('DELETE', `/api/v1/taxonomies/terms/${uncat.id}`)).status).toBe(409);

    const news = await makeTerm('News');
    const other = await makeTerm('Other');
    expect((await send('PATCH', '/api/v1/settings', { defaultCategoryId: 'missing-id' })).status).toBe(422);
    expect((await send('PATCH', '/api/v1/settings', { defaultCategoryId: news })).status).toBe(200);
    const settings = await json(await send('GET', '/api/v1/settings'));
    expect(settings.data.defaultCategoryId).toBe(news);

    expect((await send('DELETE', `/api/v1/taxonomies/terms/${news}`)).status).toBe(409);
    expect((await send('POST', `/api/v1/taxonomies/terms/${news}/merge`, { targetId: other })).status).toBe(409);
    // Once another default is chosen, the old seeded category may go.
    expect((await send('DELETE', `/api/v1/taxonomies/terms/${uncat.id}`)).status).toBe(200);

    const countOf = async (id: string) =>
      (await terms('?includeCount=true')).find((t) => t.id === id)?.postCount;
    const before = await countOf(news);
    expect(typeof before).toBe('number');
    expect((await send('POST', '/api/v1/content/post', { title: 'No Cat', slug: 'no-cat', status: 'draft' })).status).toBe(201);
    expect(await countOf(news)).toBe(before + 1);
    // Explicit category wins; pages never get the post default.
    expect((await send('POST', '/api/v1/content/post', { title: 'Has Cat', slug: 'has-cat', status: 'draft', termIds: [other] })).status).toBe(201);
    expect((await send('POST', '/api/v1/content/page', { title: 'A Page', slug: 'a-page', status: 'draft' })).status).toBe(201);
    expect(await countOf(news)).toBe(before + 1);
    expect(await countOf(other)).toBe(1);
  });

  it('term list search is literal and includeCount counts assigned posts', async () => {
    await makeTerm('100% Real');
    const found = await terms(`?search=${encodeURIComponent('100%')}`);
    expect(found.map((t) => t.name)).toEqual(['100% Real']);
    const none = await terms(`?search=${encodeURIComponent('%')}&includeCount=true`);
    expect(none.map((t) => t.name)).toEqual(['100% Real']);
    expect(none[0].postCount).toBe(0);
    const bySlug = await terms('?search=news');
    expect(bySlug.map((t) => t.slug)).toContain('news');
  });

  it('comment author URL is validated, stored and shown to moderators', async () => {
    const post = await json(await send('POST', '/api/v1/content/post', { title: 'Commented', slug: 'commented', status: 'published' }));
    const postId = post.data.post.id as string;
    const bad = await send('POST', '/api/v1/comments', {
      postId, authorName: 'Eve', authorEmail: 'eve@example.com', authorUrl: 'javascript:alert(1)', content: 'hello there',
    }, false);
    expect(bad.status).toBe(400);
    const ok = await send('POST', '/api/v1/comments', {
      postId, authorName: 'Ada', authorEmail: 'ada@example.com', authorUrl: 'https://ada.example.com/blog', content: 'nice post here',
    }, false);
    expect(ok.status).toBe(201);
    const plain = await send('POST', '/api/v1/comments', {
      postId, authorName: 'Bob', authorEmail: 'bob@example.com', content: 'no link here',
    }, false);
    expect(plain.status).toBe(201);

    const list = await json(await send('GET', '/api/v1/comments?status=all&perPage=50'));
    const ada = list.data.items.find((c) => c.authorName === 'Ada');
    const bob = list.data.items.find((c) => c.authorName === 'Bob');
    expect(ada?.authorUrl).toBe('https://ada.example.com/blog');
    expect(bob?.authorUrl).toBeNull();

    expect((await send('DELETE', `/api/v1/comments/${ada!.id}`)).status).toBe(200);
    const after = await json(await send('GET', '/api/v1/comments?status=all&perPage=50'));
    expect(after.data.items.find((c) => c.id === ada!.id)).toBeUndefined();
  });
});
