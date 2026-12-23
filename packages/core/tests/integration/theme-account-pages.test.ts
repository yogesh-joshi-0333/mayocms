import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import express from 'express';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { coreAccountPage, handleCustomThemeRequest, type InstalledTheme } from '../../src/server/services/themes/theme-service.js';

// Scan B2: with an uploaded theme active, /login, /register and /account answered 404 (the theme has no
// such pages) and an HTML theme had no /search. Account pages belong to Mayo; search uses the theme.
describe('custom theme: account pages and search', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let site: Server;
  let siteUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-theme-account-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Plain Site',
      tagline: 'Tag',
      adminUsername: 'admin',
      adminEmail: 'a@s.test',
      adminPassword: 'Password123',
    });
    // The theme dispatcher, then a stand-in for the built-in Astro pages that come after it in the app.
    const front = express();
    front.use((req, res, next) => {
      void handleCustomThemeRequest(getDatabase(process.env.DATABASE_PATH!).db, req, res, next).catch(next);
    });
    front.use((req, res) => {
      res.status(200).type('text/plain').send(`CORE ${req.path}`);
    });
    site = front.listen(0);
    await new Promise<void>((r) => site.once('listening', () => r()));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@s.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    zip.addFile('plain/theme.json', Buffer.from(JSON.stringify({ slug: 'plain', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('plain/index.html', Buffer.from('<!doctype html><html><head><title>{{pageTitle}}</title></head><body><main class="plain">{{content}}</main></body></html>'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'plain.zip');
    const up = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status, await up.clone().text()).toBe(201);
    const on = await fetch(`${baseUrl}/api/v1/themes/plain/activate`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie } });
    expect(on.status, await on.clone().text()).toBe(200);
    expect((await send('POST', '/api/v1/content/post', {
      title: 'Tomato Soup',
      slug: 'tomato-soup',
      status: 'published',
      excerpt: 'Warm and red.',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cook the tomatoes.' }] }],
    })).status).toBe(201);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => site.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('leaves /login, /register and /account to the built-in pages', async () => {
    for (const path of ['/login', '/register', '/account', '/login/']) {
      const res = await fetch(`${siteUrl}${path}?next=%2F`);
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).toBe(`CORE ${path}`);
    }
  });

  it('still serves the theme for a page named like an account page but deeper', async () => {
    const res = await fetch(`${siteUrl}/login/extra`);
    expect(res.status).toBe(404);
  });

  it('renders /search results inside the HTML theme', async () => {
    const res = await fetch(`${siteUrl}/search?q=tomato`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<main class="plain">');
    expect(html).toContain('href="/post/tomato-soup"');
    expect(html).toContain('Tomato Soup');
    expect(html).toContain('<title>Search: tomato</title>');

    const none = await (await fetch(`${siteUrl}/search?q=%3Cb%3Ezzz`)).text();
    expect(none).toContain('<main class="plain">');
    expect(none).toContain('No results for “&lt;b&gt;zzz”.');
    expect(none).not.toContain('<b>zzz');
  });

  it('lets an Astro theme that ships its own account page keep it', () => {
    const dir = join(siteDir, 'astro-own-login');
    mkdirSync(join(dir, 'pages'), { recursive: true });
    writeFileSync(join(dir, 'pages', 'login.astro'), '---\n---\n<h1>Theme login</h1>\n');
    const theme = { slug: 'own', name: 'Own', version: '1.0.0', type: 'astro', directory: dir } as InstalledTheme;
    expect(coreAccountPage(theme, '/login')).toBeNull();
    expect(coreAccountPage(theme, '/register')).toBe('register');
    expect(coreAccountPage({ ...theme, type: 'template' } as InstalledTheme, '/login')).toBe('login');
    expect(coreAccountPage(theme, '/loginx')).toBeNull();
  });
});
