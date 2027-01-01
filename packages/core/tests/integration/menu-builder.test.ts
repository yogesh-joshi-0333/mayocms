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
import { getPublicNavigation } from '../../src/server/services/content/public-content-service.js';

describe('feedback #2: menu builder (submenus, page/post links)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-menus-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Menus',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('saves nested items, links to published content only, and renders a submenu', async () => {
    const create = async (type: string, title: string, slug: string, status = 'published') =>
      ((await (await send('POST', `/api/v1/content/${type}`, { title, slug, status })).json()) as { data: { post: { id: string } } }).data.post.id;
    const aboutId = await create('page', 'About Us', 'about-us');
    const postId = await create('post', 'Launch Day', 'launch-day');
    const draftId = await create('page', 'Secret', 'secret', 'draft');

    const menu = ((await (await fetch(`${baseUrl}/api/v1/menus`, { headers: { Cookie: cookie } })).json()) as {
      data: { items: Array<{ id: string; location: string }> };
    }).data.items.find((m) => m.location === 'header')!;

    const put = (items: unknown[]) => send('PUT', `/api/v1/menus/${menu.id}`, { name: 'Main', location: 'header', items });

    // Invalid: custom without URL, page without selection, two-level nesting.
    expect((await put([{ id: 'a', label: 'A', type: 'custom', url: '' }])).status).toBe(400);
    expect((await put([{ id: 'a', label: 'A', type: 'page' }])).status).toBe(400);
    expect(
      (await put([
        { id: 'a', label: 'A', url: '/a' },
        { id: 'b', label: 'B', url: '/b', parentId: 'a' },
        { id: 'c', label: 'C', url: '/c', parentId: 'b' },
      ])).status
    ).toBe(400);

    const ok = await put([
      { id: 'home', label: 'Home', url: '/' }, // old-style item without a type still works
      { id: 'about', label: 'About', type: 'page', refId: aboutId },
      { id: 'news', label: 'News', type: 'post', refId: postId, parentId: 'about' },
      { id: 'hidden', label: 'Hidden', type: 'page', refId: draftId, parentId: 'about' },
    ]);
    expect(ok.status).toBe(200);

    expect(await getPublicNavigation('header')).toEqual([
      { label: 'Home', href: '/' },
      { label: 'About', href: '/about-us', children: [{ label: 'News', href: '/post/launch-day' }] },
    ]);

    const html = await (await fetch(`${baseUrl}/`)).text();
    expect(html).toContain('class="ap-subnav"');
    // A touch screen has no hover: this button is what opens the list there.
    expect(html).toMatch(/<button[^>]*class="ap-nav-more"[^>]*aria-label="Pages under /);
    expect(html).toContain('href="/post/launch-day"');
    expect(html).not.toContain('Hidden');
  });
  it('saving a menu that does not exist answers 404 and leaves the place of the other menu alone', async () => {
    const list = async () =>
      ((await (await fetch(`${baseUrl}/api/v1/menus`, { headers: { Cookie: cookie } })).json()) as { data: { items: Array<{ id: string; location: string }> } }).data.items;
    const before = (await list()).find((m) => m.location === 'header');
    expect(before).toBeTruthy();
    const res = await send('PUT', '/api/v1/menus/does-not-exist', { name: 'Ghost', location: 'header', items: [] });
    expect(res.status).toBe(404);
    expect((await list()).find((m) => m.location === 'header')?.id).toBe(before!.id);
  });
});
