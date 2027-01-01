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

// Wave3 public slice A (tasks 118/119 leftover): a plain-text public
// endpoint that answers 404 must say noindex just like its 200 answer,
// so a missing feed, sitemap or contact card is never indexed.
describe('wave3 public a plain-text 404 robots header', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const get = (path: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual' });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wave3-public-a-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const installed = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'Example', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' }),
    });
    expect(installed.status).toBeLessThan(300);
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

  it('marks feed, comments feed, vCard and sitemap 404s noindex, follow', async () => {
    for (const path of [
      '/category/nope/feed.xml',
      '/post/no-such-post/comments/feed.xml',
      '/author/nobody.vcf',
      '/sitemap-99.xml',
      '/sitemap-99.xml.gz',
      '/sitemap-99.txt',
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type'), path).toContain('text/plain');
      expect(res.headers.get('x-robots-tag'), path).toBe('noindex, follow');
      expect(await res.text(), path).toBe('Not found');
    }
  });

  it('marks markdown, webfinger and legacy-editor 404s noindex', async () => {
    for (const path of [
      '/no-such-page.md',
      `/.well-known/webfinger?resource=${encodeURIComponent('acct:nobody@localhost:4444')}`,
      '/rsd.xml/',
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type'), path).toContain('text/plain');
      expect(res.headers.get('x-robots-tag'), path).toBe('noindex');
      expect(await res.text(), path).toBe('Not found');
    }
  });

  it('keeps the 200 answers unchanged', async () => {
    const feed = await get('/feed.xml');
    expect(feed.status).toBe(200);
    expect(feed.headers.get('x-robots-tag')).toBe('noindex, follow');
    const sitemap = await get('/sitemap.xml');
    expect(sitemap.status).toBe(200);
    expect(sitemap.headers.get('x-robots-tag')).toBe('noindex, follow');
  });
});
