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

describe('core public: llms.txt, conditional GET, API ETag, consent categories', () => {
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-public-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Public Site',
      tagline: 'Notes for everyone',
      adminUsername: 'admin',
      adminEmail: 'a@p.test',
      adminPassword: 'Password123',
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    for (const [type, post] of [
      ['post', { title: 'Open news', slug: 'open-news', status: 'published', excerpt: 'Short note' }],
      ['post', { title: 'Members only', slug: 'members-only', status: 'published', visibility: 'members' }],
      ['post', { title: 'Draft note', slug: 'draft-note', status: 'draft' }],
      ['page', { title: 'About us', slug: 'about-us', status: 'published' }],
    ] as const) {
      expect((await send('POST', `/api/v1/content/${type}`, post)).status).toBe(201);
    }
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

  it('serves llms.txt with public pages and posts only', async () => {
    const res = await fetch(`${baseUrl}/llms.txt`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-tag')).toContain('mayo-llms');
    const text = await res.text();
    expect(text).toContain('# Public Site');
    expect(text).toContain('> Notes for everyone');
    expect(text).toContain('[About us]');
    expect(text).toContain('/about-us)');
    expect(text).toContain('[Open news]');
    expect(text).toContain('/post/open-news)');
    expect(text).toContain('/sitemap.xml');
    expect(text).not.toContain('members-only');
    expect(text).not.toContain('draft-note');
  });

  it('answers 304 to If-None-Match on sitemap, feed, robots and llms', async () => {
    for (const path of ['/sitemap.xml', '/feed.xml', '/feed.json', '/robots.txt', '/llms.txt', '/.well-known/security.txt']) {
      const first = await fetch(`${baseUrl}${path}`);
      expect(first.status, path).toBe(200);
      const etag = first.headers.get('etag');
      expect(etag, path).toBeTruthy();
      expect(first.headers.get('cache-control'), path).toContain('public');
      await first.text();
      const second = await fetch(`${baseUrl}${path}`, { headers: { 'If-None-Match': etag as string } });
      expect(second.status, path).toBe(304);
      expect(await second.text(), path).toBe('');
      const stale = await fetch(`${baseUrl}${path}`, { headers: { 'If-None-Match': '"stale"' } });
      expect(stale.status, path).toBe(200);
      await stale.text();
    }
  });

  it('gives JSON API answers an ETag and 304, private and revalidated', async () => {
    const first = await fetch(`${baseUrl}/api/v1/settings`, { headers: { Cookie: cookie } });
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(first.headers.get('cache-control')).toContain('private');
    const body = await first.text();
    expect(body).toContain('Public Site');
    const second = await fetch(`${baseUrl}/api/v1/settings`, { headers: { Cookie: cookie, 'If-None-Match': etag as string } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe('');
  });

  it('stores a partial consent choice and serves window.mayoConsent', async () => {
    const choose = await fetch(`${baseUrl}/api/v1/consent`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl },
      body: new URLSearchParams([
        ['choice', 'custom'],
        ['category', 'analytics'],
        ['category', 'junk'],
        ['back', '/'],
      ]).toString(),
    });
    expect(choose.status).toBe(303);
    const setCookies = choose.headers.getSetCookie().join('\n');
    // Partial yes: binary cookie stays declined so older plugins load nothing optional.
    expect(setCookies).toContain('mayo_consent=declined');
    expect(setCookies).toContain('mayo_consent_categories=analytics');
    const visitor = setCookies
      .split('\n')
      .map((c) => c.split(';')[0])
      .join('; ');
    const script = await fetch(`${baseUrl}/mayo-consent.js`, { headers: { Cookie: visitor } });
    expect(script.status).toBe(200);
    expect(script.headers.get('cache-control')).toContain('no-store');
    const js = await script.text();
    expect(js).toContain('window.mayoConsent');
    expect(js).toContain('"necessary","analytics"');
    expect(js).not.toContain('marketing');
    const anon = await (await fetch(`${baseUrl}/mayo-consent.js`)).text();
    expect(anon).toContain('"choice":null');
  });

  it('lists show the start of a public post without an excerpt, never the text of a locked one', async () => {
    const body = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text }] }];
    for (const post of [
      { title: 'No excerpt', slug: 'no-excerpt', contentBlocks: body('Starts with violets') },
      { title: 'For members', slug: 'for-members', visibility: 'members', contentBlocks: body('Secret orchids') },
      { title: 'With password', slug: 'with-password', visibility: 'password', password: 'open-sesame', contentBlocks: body('Secret tulips') },
    ]) {
      expect((await send('POST', '/api/v1/content/post', { ...post, status: 'published' })).status).toBe(201);
    }
    const { getPublishedPostsByAuthor, getPublishedPosts } = await import('../../src/server/services/content/public-content-service.js');
    const author = await getPublishedPostsByAuthor('admin');
    const posts = [...(await getPublishedPosts()), ...(author?.items ?? [])];
    const excerpts = (slug: string) => [...new Set(posts.filter((p) => p.slug === slug).map((p) => p.excerpt))];
    expect(excerpts('no-excerpt')).toEqual(['Starts with violets']);
    expect(excerpts('open-news')).toEqual(['Short note']);
    expect(excerpts('for-members').filter(Boolean)).toEqual([]);
    expect(excerpts('with-password').filter(Boolean)).toEqual([]);
    expect(posts.some((p) => p.slug === 'for-members')).toBe(true);
  });

  it('hides llms.txt and marks sitemap/feed noindex when indexing is off', async () => {
    const settings = ((await (await send('GET', '/api/v1/settings')).json()) as { data: Record<string, unknown> }).data;
    expect((await send('PUT', '/api/v1/settings', { ...settings, blogPublic: false })).status).toBe(200);
    try {
      const llms = await fetch(`${baseUrl}/llms.txt`);
      expect(llms.status).toBe(404);
      expect(llms.headers.get('x-robots-tag')).toContain('noindex');
      await llms.text();
      for (const path of ['/sitemap.xml', '/feed.xml']) {
        const res = await fetch(`${baseUrl}${path}`);
        expect(res.status, path).toBe(200);
        expect(res.headers.get('x-robots-tag'), path).toContain('noindex');
        await res.text();
      }
    } finally {
      const again = ((await (await send('GET', '/api/v1/settings')).json()) as { data: Record<string, unknown> }).data;
      await send('PUT', '/api/v1/settings', { ...again, blogPublic: true });
    }
  });
});
