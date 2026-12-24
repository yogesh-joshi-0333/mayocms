import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// The free Notice Bar plugin (free-plugins/mayo-notice-bar), installed from a ZIP of its folder (with its
// assets/ stylesheet) as a site owner would: a notice at the top of public pages, with a safe link, a colour
// and a date window.
const PLUGIN_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins', 'mayo-notice-bar');
const SLUG = 'mayo-notice-bar';
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

describe('free plugin: Notice Bar', () => {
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
  const save = async (settings: Record<string, unknown>) => {
    const res = await send('PUT', `/api/v1/plugins/${SLUG}/settings`, settings);
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const page = async (path: string) => {
    publicRouteCache.invalidateAll();
    return (await fetch(`${baseUrl}${path}`)).text();
  };
  const bar = (html: string) => html.match(/<span class="mayo-notice-bar[^"]*">[\s\S]*?<\/span>(?: <a [^>]*>[^<]*<\/a>)?<\/span>/)?.[0] ?? '';

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-notice-bar-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Shop', adminUsername: 'admin', adminEmail: 'admin@shop.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@shop.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const post = await send('POST', '/api/v1/content/post', {
      title: 'Winter hours',
      slug: 'winter-hours',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Open from ten.' }] }],
    });
    expect(post.status).toBe(201);

    const zip = new AdmZip();
    for (const f of files(PLUGIN_DIR)) zip.addFile(`${SLUG}/${relative(PLUGIN_DIR, f).split(sep).join('/')}`, readFileSync(f));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${SLUG}.zip`);
    const upload = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    const toggle = await send('POST', `/api/v1/plugins/${SLUG}/toggle`, { grantedPermissions: permissions });
    expect(toggle.status, await toggle.clone().text()).toBe(200);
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

  it('shows nothing until the owner writes a notice, and links its stylesheet', async () => {
    const home = await page('/');
    expect(home).not.toContain('mayo-notice-bar--');
    expect(home).toContain('<link rel="stylesheet" href="/plugin-assets/mayo-notice-bar/notice-bar.css">');
    const css = await fetch(`${baseUrl}/plugin-assets/mayo-notice-bar/notice-bar.css`);
    expect(css.status).toBe(200);
    expect(await css.text()).toContain('.mayo-notice-bar--warning');
  });

  it('prints the escaped notice with its colour and a local or https link on every page', async () => {
    await save({ message: 'Winter sale: 20% off <b>everything</b> & more', link_url: '/sale?from=bar&x=1', link_label: 'Shop now', style: 'warning' });
    for (const path of ['/', '/post/winter-hours']) {
      expect(bar(await page(path))).toBe(
        '<span class="mayo-notice-bar mayo-notice-bar--warning"><span class="mayo-notice-bar__text">Winter sale: 20% off &lt;b&gt;everything&lt;/b&gt; &amp; more</span>' +
          ' <a href="/sale?from=bar&amp;x=1" rel="noopener noreferrer">Shop now</a></span>'
      );
    }
    await save({ link_url: 'https://events.example.com/fair', style: 'success' });
    expect(bar(await page('/'))).toContain('mayo-notice-bar--success');
    expect(bar(await page('/'))).toContain('<a href="https://events.example.com/fair" rel="noopener noreferrer">Shop now</a>');
  });

  it('drops links that are not a page of the site or an http(s) address', async () => {
    for (const link_url of ['javascript:alert(1)', '//evil.example/x', '/\\evil.example', 'data:text/html,hi', 'ftp://files.example/']) {
      await save({ link_url });
      const html = bar(await page('/'));
      expect(html, link_url).toContain('Winter sale');
      expect(html, link_url).not.toContain('<a');
    }
  });

  it('keeps to the date window, end day included, and hides the bar for a date it cannot read', async () => {
    await save({ link_url: '', starts: day(1), ends: '' });
    expect(bar(await page('/'))).toBe('');
    await save({ starts: day(-2), ends: day(-1) });
    expect(bar(await page('/'))).toBe('');
    await save({ starts: day(0), ends: day(0) });
    expect(bar(await page('/'))).toContain('Winter sale');
    await save({ starts: '', ends: '31/12/2099' });
    expect(bar(await page('/'))).toBe('');
    await save({ starts: '2026-02-31', ends: '' });
    expect(bar(await page('/'))).toBe('');
    await save({ starts: '', ends: '' });
    expect(bar(await page('/'))).toContain('Winter sale');
  });

  it('can show on the home page only, and an empty notice hides the bar', async () => {
    await save({ home_only: true });
    expect(bar(await page('/'))).toContain('Winter sale');
    expect(bar(await page('/post/winter-hours'))).toBe('');
    await save({ home_only: false, message: '   ' });
    expect(bar(await page('/'))).toBe('');
  });
});
