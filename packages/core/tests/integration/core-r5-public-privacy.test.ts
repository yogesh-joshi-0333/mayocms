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

describe('R5 public/SEO/privacy', () => {
  let siteDir: string;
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r5-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R5 Site', adminUsername: 'admin', adminEmail: 'a@r5.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toBeTruthy();
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    expect((await send('POST', '/api/v1/content/post', { title: 'Visible zebrafish', slug: 'visible-zebra', status: 'published' })).status).toBe(201);
    expect((await send('POST', '/api/v1/content/post', { title: 'Future zebrafish', slug: 'future-zebra', status: 'published', publishedAt: future })).status).toBe(201);
    expect((await send('POST', '/api/v1/content/page', { title: 'About us', slug: 'about-us', status: 'published', excerpt: 'About' })).status).toBe(201);
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('future-dated published posts stay out of home listing and search', async () => {
    const home = await (await fetch(`${baseUrl}/`)).text();
    expect(home).toContain('visible-zebra');
    expect(home).not.toContain('future-zebra');
    const search = JSON.stringify(await (await fetch(`${baseUrl}/api/v1/search?q=zebrafish`)).json());
    expect(search).toContain('visible-zebra');
    expect(search).not.toContain('future-zebra');
  });

  it('per-post-type feeds list that type only; unknown type 404s', async () => {
    const pages = await fetch(`${baseUrl}/page/feed.xml`);
    expect(pages.status).toBe(200);
    const xml = await pages.text();
    expect(xml).toContain('/about-us</link>');
    expect(xml).not.toContain('visible-zebra');
    const posts = await (await fetch(`${baseUrl}/post/feed.json`)).json() as { items: Array<{ url: string }> };
    expect(posts.items.some((i) => i.url.endsWith('/post/visible-zebra'))).toBe(true);
    expect((await fetch(`${baseUrl}/no-such-type/feed.xml`)).status).toBe(404);
  });

  it('redirect chains flatten on create and update; a 410 end makes the new rule 410', async () => {
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/old-b', toUrl: '/final', statusCode: 301 })).status).toBe(201);
    const a = await (await send('POST', '/api/v1/redirects', { fromPath: '/old-a', toUrl: '/old-b', statusCode: 301 })).json() as { data: { toUrl: string } };
    expect(a.data.toUrl).toBe('/final');
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/gone-b', statusCode: 410 })).status).toBe(201);
    const g = await (await send('POST', '/api/v1/redirects', { fromPath: '/gone-a', toUrl: '/gone-b', statusCode: 301 })).json() as { data: { toUrl: string; statusCode: number } };
    expect(g.data.statusCode).toBe(410);
    expect(g.data.toUrl).toBe('');
    const list = await (await send('GET', '/api/v1/redirects?limit=100')).json() as { data: { items: Array<{ id: string; fromPath: string }> } };
    const oldB = list.data.items.find((i) => i.fromPath === '/old-b')!;
    const upd = await (await send('PATCH', `/api/v1/redirects/${oldB.id}`, { toUrl: '/gone-b' })).json() as { data: { statusCode: number } };
    expect(upd.data.statusCode).toBe(410);
  });

  it('gpc.json declares support and privacy export names browser-stored data', async () => {
    const gpc = await fetch(`${baseUrl}/.well-known/gpc.json`);
    expect(gpc.status).toBe(200);
    expect(((await gpc.json()) as { gpc: boolean }).gpc).toBe(true);
    const res = await send('POST', '/api/v1/users/privacy/export', { email: 'a@r5.test' });
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { browserData: Array<{ key: string; purpose: string }> } };
    expect(body.data.browserData.some((b) => b.key === 'mayo_consent')).toBe(true);
    expect(body.data.browserData.every((b) => b.purpose.length > 0)).toBe(true);
  });
});
