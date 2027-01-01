import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// Wave1 AG5 public correctness (H7 + task 119 leftovers): the themed 404 and
// the owner's 410 page are never shared-cached, a deleted post answers the
// themed 404 (owner decision: 404, not 410), and /search answers plainly.
describe('wave1 ag5 public correctness', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(auth && cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wave1-ag5-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const installed = await send(
      'POST',
      '/api/v1/setup/install',
      { siteTitle: 'Example', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' },
      false
    );
    expect(installed.status).toBeLessThan(300);
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'Password123' }, false);
    expect(login.status).toBeLessThan(300);
    cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    expect(cookie).not.toBe('');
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

  it('themed 404 is noindex and never shared-cached (a page created later must answer)', async () => {
    const res = await fetch(`${baseUrl}/no-such-page-ag5`);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    expect(res.headers.get('cache-control') ?? '').not.toContain('s-maxage');
    const html = await res.text();
    expect(html).toContain('404');
    expect(html).toContain('/search');
  });

  it("owner's 410 page is noindex, no-store and readable on a phone", async () => {
    const created = await send('POST', '/api/v1/redirects', { fromPath: '/removed-ag5', statusCode: 410 });
    expect(created.status).toBe(201);
    const res = await fetch(`${baseUrl}/removed-ag5`, { redirect: 'manual' });
    expect(res.status).toBe(410);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    const html = await res.text();
    expect(html).toContain('410 Gone');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('/search');
  });

  it('a deleted post answers the themed 404, not 410 (owner decision)', async () => {
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Soon deleted', slug: 'soon-deleted-ag5', status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }],
    });
    expect(created.status).toBeLessThan(300);
    const id = String(((await created.json()) as { data: { post: { id: string } } }).data.post.id);
    expect((await fetch(`${baseUrl}/post/soon-deleted-ag5`)).status).toBe(200);
    await send('PATCH', `/api/v1/content/post/${id}`, { status: 'trash' });
    publicRouteCache.invalidateAll();
    const trashed = await fetch(`${baseUrl}/post/soon-deleted-ag5`);
    expect(trashed.status).toBe(404);
    expect(trashed.headers.get('x-robots-tag')).toContain('noindex');
    const del = await send('DELETE', `/api/v1/content/post/${id}?permanent=true`);
    expect([200, 204]).toContain(del.status);
    publicRouteCache.invalidateAll();
    expect((await fetch(`${baseUrl}/post/soon-deleted-ag5`)).status).toBe(404);
  });

  it('/search answers 200 noindex with and without a query (H7)', async () => {
    for (const path of ['/search', '/search?q=hello', '/search?q=']) {
      const res = await fetch(`${baseUrl}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-robots-tag'), path).toContain('noindex');
      await res.text();
    }
  });
});
