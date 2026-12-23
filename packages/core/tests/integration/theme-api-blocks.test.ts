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
import { getPost } from '../../src/server/theme-api.js';

// Scan A11: images, galleries, buttons and columns vanished from theme HTML and the WP API.
describe('media and layout blocks reach themes and the WP API', () => {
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

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-theme-blocks-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Blocks',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const res = await send('POST', '/api/v1/content/post', {
      title: 'Media Post',
      slug: 'media-post',
      status: 'published',
      contentBlocks: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] },
        { type: 'image', attrs: { src: 'https://cdn.example.com/cat.jpg', alt: 'Cat' } },
        { type: 'gallery', attrs: { images: [{ url: '/uploads/a.png', alt: 'A' }] } },
        { type: 'button', attrs: { label: 'Shop now', url: '/shop', style: 'primary' } },
        { type: 'columns', attrs: { columns: 2, items: ['Left', 'Right'] } },
        { type: 'rawHtml', attrs: { html: '<img src="https://evil.example/x.png" onerror="alert(1)"><p>Plugin</p>' } },
      ],
    });
    expect(res.status).toBe(201);
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const expectBlocks = (html: string) => {
    expect(html).toContain('<img src="https://cdn.example.com/cat.jpg" alt="Cat"');
    expect(html).toContain('<img src="/uploads/a.png" alt="A"');
    expect(html).toContain('<a href="/shop">Shop now</a>');
    expect(html).toContain('<div>Left</div><div>Right</div>');
    // Plugin HTML still goes through the strict allowlist: no image, no handler.
    expect(html).toContain('Plugin');
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('onerror');
  };

  it('keeps them in the theme API post html', async () => {
    const post = await getPost('post', 'media-post');
    expect(post).not.toBeNull();
    expectBlocks(post!.html);
  });

  it('keeps them in /wp-json/wp/v2/posts content.rendered', async () => {
    const list = (await (await send('GET', '/wp-json/wp/v2/posts')).json()) as Array<{ slug: string; content: { rendered: string } }>;
    const post = list.find((p) => p.slug === 'media-post');
    expect(post).toBeDefined();
    expectBlocks(post!.content.rendered);
  });
});
