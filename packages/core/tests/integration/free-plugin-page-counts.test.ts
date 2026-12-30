import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { runSchedule } from '../../src/server/services/plugins/plugin-schedules.js';

// The free Page Counts plugin (free-plugins/mayo-page-counts), installed from a ZIP of its folder as a site owner
// would. It counts public page views from the page_view action (TASKS R4c): per day, per page and per linking
// site, with no cookie, IP address or query string.
const PLUGIN_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins', 'mayo-page-counts');
const SLUG = 'mayo-page-counts';
const MODEL = 'mayo_page_counts_count';
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

describe('free plugin: Page Counts', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, withCookie = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(withCookie && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const visit = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(baseUrl + path, { headers: { 'User-Agent': BROWSER, Accept: 'text/html', ...headers } });
    await res.text();
    return res.status;
  };
  const report = async (path: string) => {
    const res = await send('GET', `/api/v1/${SLUG}${path}`);
    expect(res.status, await res.clone().text()).toBe(200);
    return res.json() as Promise<Array<Record<string, unknown>>>;
  };
  /** Waits until the plugin has written the expected total for today. */
  const totalToday = async (expected: number) => {
    for (let i = 0; i < 40; i++) {
      const stats = await report('/stats');
      if (stats[0]?.value === expected) return stats;
      await new Promise((r) => setTimeout(r, 100));
    }
    return report('/stats');
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-page-counts-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Blog', adminUsername: 'admin', adminEmail: 'admin@blog.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@blog.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    for (const f of readdirSync(PLUGIN_DIR)) zip.addFile(`${SLUG}/${f}`, readFileSync(join(PLUGIN_DIR, f)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${SLUG}.zip`);
    const upload = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    const toggle = await send('POST', `/api/v1/plugins/${SLUG}/toggle`, { grantedPermissions: permissions });
    expect(toggle.status, await toggle.clone().text()).toBe(200);
    const settings = await send('PUT', `/api/v1/plugins/${SLUG}/settings`, { ignore_hosts: 'https://www.blog.test/\nself.test' });
    expect(settings.status, await settings.clone().text()).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('counts views per day, page and linking site, without query strings, bots or ignored hosts', async () => {
    // Several at once: none of them may be lost.
    const statuses = await Promise.all([
      visit('/', { Referer: 'https://www.News.example.com/story?id=7' }),
      visit('/?utm_source=mail', { Referer: 'https://news.example.com/' }),
      visit('/'),
      visit('/', { Referer: 'https://blog.test/about' }),
      visit('/', { Referer: 'http://self.test/' }),
    ]);
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
    await visit('/', { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
    await visit('/api/v1/health');

    const stats = await totalToday(5);
    expect(stats).toEqual([
      { label: 'Today', value: 5 },
      { label: 'Last 7 days', value: 5 },
      { label: 'Last 30 days', value: 5 },
    ]);
    // The plugin writes the total first and the page and the site after it, so wait for those writes too.
    await vi.waitFor(async () => {
      expect(await report('/top-pages')).toEqual([{ id: '/', item: '/', views: 5 }]);
      expect(await report('/top-referrers')).toEqual([{ id: 'news.example.com', item: 'news.example.com', views: 2 }]);
    }, { timeout: 4000, interval: 100 });
    const days = await report('/days');
    expect(days).toEqual([{ day: new Date().toISOString().slice(0, 10), views: 5 }]);
  });

  it('keeps the report for admins only', async () => {
    for (const path of ['/stats', '/days', '/top-pages', '/top-referrers']) {
      expect((await send('GET', `/api/v1/${SLUG}${path}`, undefined, false)).status).toBe(401);
    }
  });

  it('removes days older than the keep_days setting', async () => {
    const old = await send('POST', `/api/v1/models/${MODEL}`, { day: '2020-01-01', kind: 'page', item: '/old', views: 3 });
    expect(old.status, await old.clone().text()).toBe(201);
    const recent = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    expect((await send('POST', `/api/v1/models/${MODEL}`, { day: recent, kind: 'page', item: '/recent', views: 2 })).status).toBe(201);
    expect(await runSchedule(SLUG, 'cleanup')).toBe(true);
    const body = (await (await send('GET', `/api/v1/models/${MODEL}?limit=100`)).json()) as { data?: { items: Array<{ item: string }> }; items?: Array<{ item: string }> };
    const items = body.data?.items ?? body.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    expect(items.map((i) => i.item)).not.toContain('/old');
    expect(items.map((i) => i.item)).toContain('/recent');
    expect(await report('/top-pages')).toEqual([
      { id: '/', item: '/', views: 5 },
      { id: '/recent', item: '/recent', views: 2 },
    ]);
  });
});
