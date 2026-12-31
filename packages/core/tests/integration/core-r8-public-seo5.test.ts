import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { eq } from 'drizzle-orm';

// Round 8 public/SEO/privacy: themed 404 suggestions, private-page noindex,
// core-owned public addresses, /.well-known/change-password.
describe('core r8 public seo5', () => {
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

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r8seo-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R8', adminUsername: 'admin', adminEmail: 'a@a.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'Password123' });
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).not.toBe('');

    const mk = async (body: Record<string, unknown>) => {
      const res = await send('POST', '/api/v1/content/post', { contentBlocks: [], ...body });
      expect(res.status, await res.clone().text()).toBe(201);
      return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
    };
    await mk({ title: 'Gujarati Recipes Guide', slug: 'gujarati-recipes-guide', status: 'published' });
    await mk({ title: 'Secret Draft Recipes', slug: 'gujarati-recipes-draft', status: 'draft' });
    await mk({ title: 'Members Recipes', slug: 'gujarati-recipes-members', status: 'published', visibility: 'members' });
    const futureId = await mk({ title: 'Future Recipes', slug: 'gujarati-recipes-future', status: 'published' });
    const { db } = getDatabase();
    const { posts } = schemaFor(db);
    await execRun(db.update(posts).set({ publishedAt: new Date(Date.now() + 86400000).toISOString() }).where(eq(posts.id, futureId)));
    publicRouteCache.invalidateAll();
  });

  afterAll(async () => {
    closeDatabase();
    publicRouteCache.invalidateAll();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('themed 404 suggests similar public pages only, with search and noindex', async () => {
    const res = await fetch(`${baseUrl}/post/gujarati-recipes-old`);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    const html = await res.text();
    expect(html).toContain('Gujarati Recipes Guide');
    expect(html).toContain('href="/post/gujarati-recipes-guide"');
    expect(html).not.toContain('Secret Draft Recipes');
    expect(html).not.toContain('Members Recipes');
    expect(html).not.toContain('Future Recipes');
    expect(html).toContain('action="/search"');
    expect(html).toMatch(/<meta name="robots" content="noindex, follow"/);
  });

  it('sign-in, register, account and search pages say noindex in header and meta', async () => {
    for (const path of ['/login', '/register', '/search?q=recipes']) {
      const res = await fetch(`${baseUrl}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-robots-tag'), path).toContain('noindex');
      expect(await res.text(), path).toMatch(/<meta name="robots" content="noindex/);
    }
    const account = await fetch(`${baseUrl}/account`, { headers: { Cookie: cookie } });
    expect(account.status).toBe(200);
    expect(account.headers.get('x-robots-tag')).toContain('noindex');
    expect(await account.text()).toMatch(/<meta name="robots" content="noindex/);
  });

  it('change-password well-known goes to the account page; robots guards previews', async () => {
    const res = await fetch(`${baseUrl}/.well-known/change-password`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login?next=/account');
    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    expect(robots).toContain('Disallow: /__preview');
    expect(robots).not.toContain('Disallow: /login');
  });

  it('a redirect cannot shadow a core public address', async () => {
    for (const fromPath of ['/login', '/account', '/__preview']) {
      const res = await send('POST', '/api/v1/redirects', { fromPath, toUrl: '/elsewhere', statusCode: 302 });
      expect(res.status, fromPath).toBe(400);
    }
  });
});
