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
import { resolveRoute } from '../../src/server/theme-api.js';
import { getHomeFeedPage } from '../../src/server/services/content/public-content-service.js';

// Scan B19: on a site with English and French, /fr listed the posts of every language.
describe('listings show one language on a multilingual site', () => {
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
  const slugs = (posts: Array<{ slug: string }> | undefined) => (posts ?? []).map((p) => p.slug).filter((s) => s.startsWith('zebra-')).sort(); // setup adds a sample post

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-locale-list-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'A', adminUsername: 'admin', adminEmail: 'a@a.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@a.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    // One language only at first: every post is listed, whatever its locale (today's behaviour).
    const term = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' });
    const termId = ((await term.json()) as { data: { term: { id: string } } }).data.term.id;
    for (const [slug, locale, title] of [
      ['zebra-en', 'en', 'Zebra story'],
      ['zebra-fr', 'fr', 'Zebra histoire'],
      ['zebra-de', 'de', 'Zebra Geschichte'],
    ] as const) {
      const res = await send('POST', '/api/v1/content/post', { title, slug, locale, status: 'published', contentBlocks: [], termIds: [termId] });
      expect(res.status, await res.clone().text()).toBe(201);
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

  it('lists every post while the site has one language', async () => {
    expect(slugs((await resolveRoute(new URL('http://x/'))).posts)).toEqual(['zebra-de', 'zebra-en', 'zebra-fr']);
    expect(slugs((await getHomeFeedPage('1')).posts)).toEqual(['zebra-de', 'zebra-en', 'zebra-fr']);
  });

  it('lists only the posts of the language in the address', async () => {
    const saved = await send('PUT', '/api/v1/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'fr'] });
    expect(saved.status, await saved.clone().text()).toBe(200);

    // /fr: French only, on the home feed, the post archive, a category and search.
    for (const path of ['/fr', '/fr/post', '/fr/category/news', '/fr/search?q=zebra']) {
      const route = await resolveRoute(new URL(`http://x${path}`));
      expect(route.locale, path).toBe('fr');
      expect(slugs(route.posts), path).toEqual(['zebra-fr']);
    }

    // Default language (no prefix): its own posts, plus posts in a language the site does not list
    // (so nothing written before the language was turned off disappears), never French.
    for (const path of ['/', '/post', '/category/news', '/search?q=zebra']) {
      const route = await resolveRoute(new URL(`http://x${path}`));
      expect(route.locale, path).toBe('en');
      expect(slugs(route.posts), path).toEqual(['zebra-de', 'zebra-en']);
    }
    expect(slugs((await getHomeFeedPage('1', 'en')).posts)).toEqual(['zebra-de', 'zebra-en']);
    expect(slugs((await getHomeFeedPage('1', 'fr')).posts)).toEqual(['zebra-fr']);

    // A single post still opens at its own address.
    expect((await resolveRoute(new URL('http://x/fr/post/zebra-fr'))).post?.slug).toBe('zebra-fr');
  });
});
