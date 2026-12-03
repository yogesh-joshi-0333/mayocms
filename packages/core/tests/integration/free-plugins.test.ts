import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// The free plugins in free-plugins/ (Mayo SEO, Social Share, Related Posts), installed from a ZIP of their
// folder exactly as a site owner would, approved, activated and checked on the public site.
const PLUGINS_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins');

describe('free plugins', () => {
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
  const install = async (slug: string) => {
    const dir = join(PLUGINS_DIR, slug);
    const zip = new AdmZip();
    for (const f of readdirSync(dir)) zip.addFile(`${slug}/${f}`, readFileSync(join(dir, f)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    expect((await send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions })).status).toBe(200);
  };
  const page = async (path: string) => {
    publicRouteCache.invalidateAll();
    return (await fetch(`${baseUrl}${path}`)).text();
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-free-plugins-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Plugins', adminUsername: 'admin', adminEmail: 'admin@plugins.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@plugins.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const text = (t: string) => [{ type: 'paragraph', content: [{ type: 'text', text: t }] }];
    for (const [title, slug] of [
      ['Speed tips for small websites', 'speed-tips'],
      ['More speed tips for websites', 'more-speed-tips'],
      ['A recipe for apple pie', 'apple-pie'],
    ]) {
      expect((await send('POST', '/api/v1/content/post', { title, slug, status: 'published', contentBlocks: text(title!) })).status).toBe(201);
    }
    for (const slug of ['mayo-seo', 'mayo-social-share', 'mayo-related-posts']) await install(slug);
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

  it('Mayo SEO prints only valid extra meta tags from its settings, and noindex on search pages', async () => {
    expect(
      (await send('PUT', '/api/v1/plugins/mayo-seo/settings', { google_verification: 'abc123', twitter_site: 'mayocms', theme_color: '#111113', facebook_app_id: 'javascript:alert(1)' })).status
    ).toBe(200);
    const html = await page('/post/speed-tips');
    expect(html).toMatch(/<meta name="google-site-verification" content="abc123"/);
    expect(html).toMatch(/<meta name="twitter:site" content="@mayocms"/);
    expect(html).toMatch(/<meta name="theme-color" content="#111113"/);
    expect(html).not.toContain('fb:app_id');
    expect(await page('/search?q=speed')).toMatch(/<meta name="robots" content="noindex, follow"/);
  });

  it('Social Share adds plain share links with the full page URL', async () => {
    const html = await page('/post/speed-tips');
    expect(html).toContain('<h3>Share this</h3>');
    expect(html).toContain(`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(`${process.env.SITE_URL ?? 'http://localhost:4444'}`.replace(/\/+$/, ''))}`);
    expect(html).toContain('mailto:?subject=Speed%20tips%20for%20small%20websites');
    expect(html).not.toContain('&amp;amp;');
  });

  it('Related Posts lists the most related posts first and never the post itself', async () => {
    const html = await page('/post/speed-tips');
    const section = html.slice(html.indexOf('<h3>Related posts</h3>'));
    expect(section).toContain('More speed tips for websites');
    expect(section.indexOf('More speed tips')).toBeLessThan(section.indexOf('apple pie') === -1 ? Infinity : section.indexOf('apple pie'));
    expect(section.split('</ul>')[0]).not.toContain('href="/post/speed-tips"');
  });
});
