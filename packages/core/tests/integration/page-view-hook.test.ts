import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { isBotAgent, referrerHostOf } from '../../src/server/services/plugins/page-view.js';

// TASKS R4c: plugins (privacy-friendly analytics) hear a `page_view` action for every public HTML page a person
// opens, cached pages included. No IP, cookie, user agent or query string; bots, API calls and the admin are skipped.

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

describe('page_view action', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  const views: unknown[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(base + path, { headers: { 'User-Agent': BROWSER, Accept: 'text/html', ...headers } });
  const settle = () => new Promise((r) => setTimeout(r, 150));

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-page-view-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${base}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ siteTitle: 'V', adminUsername: 'admin', adminEmail: 'a@v.test', adminPassword: 'Password123' }),
    });
    pluginEngine.hooks.on('page_view', (payload) => void views.push(payload), 10, 'page-view-test');
  });

  afterEach(() => {
    views.length = 0;
  });

  afterAll(async () => {
    pluginEngine.removeAllForPlugin('page-view-test');
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('fires for every public page a person opens, cached or not, with the path and referrer host only', async () => {
    const first = await get('/?utm_source=mail', { Referer: 'https://News.Example.com/story?id=7', Cookie: 'theme=dark', 'CF-IPCountry': 'IN' });
    expect(first.status).toBe(200);
    await first.text();
    const second = await get('/');
    expect(second.status).toBe(200);
    await second.text();
    await settle();
    // Country comes only from the host/CDN header; without one it is null.
    expect(views).toEqual([
      { path: '/', referrerHost: 'news.example.com', country: 'IN' },
      { path: '/', referrerHost: null, country: null },
    ]);
  });

  it('skips bots, prefetches, API calls, the admin and pages that are not found', async () => {
    await (await get('/', { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' })).text();
    await (await fetch(`${base}/`, { headers: { 'User-Agent': '' } })).text();
    await (await get('/', { 'Sec-Purpose': 'prefetch' })).text();
    await (await get('/api/v1/health')).text();
    await (await get('/admin')).text();
    const missing = await get('/no-such-page-here');
    await missing.text();
    await settle();
    // Without a built public site every address answers with the placeholder page, so only check 404s when they happen.
    expect(views).toEqual(missing.status === 200 ? [{ path: '/no-such-page-here', referrerHost: null, country: null }] : []);
  });

  it('knows bots and reads only the host of a referrer', () => {
    expect(isBotAgent(BROWSER)).toBe(false);
    expect(isBotAgent(undefined)).toBe(true);
    expect(isBotAgent('curl/8.5.0')).toBe(true);
    expect(isBotAgent('facebookexternalhit/1.1')).toBe(true);
    expect(referrerHostOf('https://a.example:8443/x?y=1')).toBe('a.example:8443');
    expect(referrerHostOf('android-app://com.example')).toBeNull();
    expect(referrerHostOf('not a url')).toBeNull();
    expect(referrerHostOf(undefined)).toBeNull();
  });
});
