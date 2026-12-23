import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import express from 'express';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { handleCustomThemeRequest } from '../../src/server/services/themes/theme-service.js';
import { getPublishedPostBySlug } from '../../src/server/services/content/public-content-service.js';
import { buildWidgetContext, widgetHtml } from '../../src/server/services/content/design-layout.js';
import { formatSiteDate, getSite } from '../../src/server/theme-api.js';

// Scan B8: Settings → Reading timezone and date format were saved but no theme date used them.
// 2026-03-01 20:30 UTC is 2 March, 02:00 in India.
const PUBLISHED = '2026-03-01T20:30:05.000Z';
const EXPECTED = '2 March 2026 at 02:00';

describe('timezone and date format settings drive site dates', () => {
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-site-date-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Date Site',
      tagline: 'Tag',
      adminUsername: 'admin',
      adminEmail: 'a@d.test',
      adminPassword: 'Password123',
    });
    const front = express();
    front.use((req, res, next) => {
      void handleCustomThemeRequest(getDatabase(process.env.DATABASE_PATH!).db, req, res, next).catch(next);
    });
    site = front.listen(0);
    await new Promise<void>((r) => site.once('listening', () => r()));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@d.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    zip.addFile('dated/theme.json', Buffer.from(JSON.stringify({ slug: 'dated', name: 'Dated', version: '1.0.0', type: 'template' })));
    zip.addFile('dated/index.html', Buffer.from('<!doctype html><html><head><title>{{pageTitle}}</title></head><body><main>{{content}}</main></body></html>'));
    zip.addFile('dated/post.html', Buffer.from('<!doctype html><html><head><title>{{pageTitle}}</title></head><body><p class="when">{{postDate}}</p><main>{{content}}</main></body></html>'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'dated.zip');
    const up = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status, await up.clone().text()).toBe(201);
    const on = await fetch(`${baseUrl}/api/v1/themes/dated/activate`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie } });
    expect(on.status, await on.clone().text()).toBe(200);
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Spring Notes',
      slug: 'spring-notes',
      status: 'published',
      publishedAt: PUBLISHED,
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello.' }] }],
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const saved = await send('PATCH', '/api/v1/settings', { timezone: 'Asia/Kolkata', dateFormat: 'D MMMM YYYY [at] HH:mm' });
    expect(saved.status, await saved.clone().text()).toBe(200);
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

  it('refuses a time zone that does not exist', async () => {
    const res = await send('PATCH', '/api/v1/settings', { timezone: 'Mars/Olympus' });
    expect(res.status).toBe(400);
    const settings = (await (await send('GET', '/api/v1/settings')).json()) as { data?: { timezone?: string }; timezone?: string };
    expect(settings.data?.timezone ?? settings.timezone).toBe('Asia/Kolkata');
  });

  it('gives themes the settings and a formatter', async () => {
    const s = await getSite();
    expect(s.timezone).toBe('Asia/Kolkata');
    expect(s.dateFormat).toBe('D MMMM YYYY [at] HH:mm');
    expect(formatSiteDate(PUBLISHED, s)).toBe(EXPECTED);
  });

  it('uses them in the visual editor date widget', async () => {
    const post = await getPublishedPostBySlug('post', 'spring-notes');
    expect(post?.publishedAt).toBe(PUBLISHED);
    const ctx = await buildWidgetContext(post!);
    expect(widgetHtml('post-date', ctx)).toBe(EXPECTED);
    expect(widgetHtml('posts-grid', { ...ctx, items: [post!] })).toContain(`<p class="mayo-card-date">${EXPECTED}</p>`);
  });

  it('fills {{postDate}} in HTML template themes', async () => {
    const html = await (await fetch(`${siteUrl}/post/spring-notes`)).text();
    expect(html).toContain(`<p class="when"><time datetime="${PUBLISHED}">${EXPECTED}</time></p>`);
    const home = await (await fetch(`${siteUrl}/`)).text();
    expect(home).not.toContain('<time');
  });
});
