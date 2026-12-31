import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';

describe('feedback #1: download starter theme / plugin from the admin', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  const upload = (kind: 'themes' | 'plugins', zip: ArrayBuffer, name: string) => {
    const form = new FormData();
    form.append('file', new Blob([zip], { type: 'application/zip' }), name);
    return fetch(`${baseUrl}/api/v1/${kind}/upload`, { method: 'POST', headers: { Cookie: cookie, Origin: baseUrl }, body: form });
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-starter-dl-'));
    mkdirSync(join(tempBaseDir, 'node_modules'), { recursive: true });
    symlinkSync(PACKAGE_DIR, join(tempBaseDir, 'node_modules', 'mayocms'), process.platform === 'win32' ? 'junction' : 'dir');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await post('/api/v1/setup/install', {
      siteTitle: 'Starter DL',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    if (baseUrl) await post('/api/v1/themes/default/activate', {});
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('only admins can download, and the ZIP holds the documented files', async () => {
    expect((await fetch(`${baseUrl}/api/v1/themes/starter.zip`)).status).toBe(401);
    const res = await fetch(`${baseUrl}/api/v1/themes/starter.zip?slug=acme-theme`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('acme-theme.zip');
    const names = new AdmZip(Buffer.from(await res.arrayBuffer())).getEntries().map((e) => e.entryName).sort();
    expect(names).toEqual([
      'acme-theme/README.md',
      'acme-theme/archive.html',
      'acme-theme/assets/style.css',
      'acme-theme/index.html',
      'acme-theme/post.html',
      'acme-theme/theme.json',
    ]);
  });

  it('a downloaded starter theme uploads and activates as-is', async () => {
    const zip = await (await fetch(`${baseUrl}/api/v1/themes/starter.zip?slug=round-trip`, { headers: { Cookie: cookie } })).arrayBuffer();
    expect((await upload('themes', zip, 'round-trip.zip')).status).toBe(201);
    expect((await post('/api/v1/themes/round-trip/activate', {})).status).toBe(200);
    expect(await (await fetch(`${baseUrl}/`)).text()).toContain('/theme-assets/style.css');
  });

  it('a downloaded starter plugin uploads, activates with consent and serves its route', async () => {
    const zip = await (await fetch(`${baseUrl}/api/v1/plugins/starter.zip?slug=round-plugin`, { headers: { Cookie: cookie } })).arrayBuffer();
    expect((await upload('plugins', zip, 'round-plugin.zip')).status).toBe(201);
    const toggle = await post('/api/v1/plugins/round-plugin/toggle', {
      grantedPermissions: ['hooks:save_post', 'hooks:the_content', 'rest:register'],
    });
    expect(toggle.status).toBe(200);
    expect(await (await fetch(`${baseUrl}/api/v1/round-plugin/hello`)).json()).toEqual({ plugin: 'round-plugin', ok: true });
  });

  it('a downloaded astro starter theme uploads, activates and renders / and /post/hello-world', async () => {
    await post('/api/v1/content/post', {
      title: 'Hello World',
      slug: 'hello-world',
      status: 'published',
    });

    const res = await fetch(`${baseUrl}/api/v1/themes/starter.zip?kind=astro&slug=astro-starter`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
    const zipBuf = await res.arrayBuffer();
    const names = new AdmZip(Buffer.from(zipBuf)).getEntries().map((e) => e.entryName).sort();
    expect(names).toEqual([
      'astro-starter/README.md',
      'astro-starter/components/Comments.astro',
      'astro-starter/components/PostCard.astro',
      'astro-starter/layouts/Base.astro',
      'astro-starter/public/style.css',
      'astro-starter/templates/404.astro',
      'astro-starter/templates/archive.astro',
      'astro-starter/templates/index.astro',
      'astro-starter/templates/page.astro',
      'astro-starter/templates/single.astro',
      'astro-starter/theme.json',
    ]);

    expect((await upload('themes', zipBuf, 'astro-starter.zip')).status).toBe(201);
    expect((await post('/api/v1/themes/astro-starter/activate', {})).status).toBe(200);

    const homeHtml = await (await fetch(`${baseUrl}/`)).text();
    expect(homeHtml).toContain('Starter DL');

    const postHtml = await (await fetch(`${baseUrl}/post/hello-world`)).text();
    expect(postHtml).toContain('Hello World');
    // What a site owner expects from a copy of the default theme: search, comments, and no pages among the posts.
    expect(homeHtml).toContain('action="/search"');
    expect(postHtml).toContain('data-comment-form');
    expect(homeHtml).not.toMatch(/<article class="post-card"[^>]*>\s*<h2><a href="\/about"/);
  }, 180_000);
});
