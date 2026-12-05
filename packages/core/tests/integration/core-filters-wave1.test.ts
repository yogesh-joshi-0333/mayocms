import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// P1-2 filters: wp_nav_menu_items (checked links) and comment_text (plain text) on the public site.

describe('core filters wave 1', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-filters-wave1-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'F', adminUsername: 'admin', adminEmail: 'a@f.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@f.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('plugins change menus and comment text, within safe limits', async () => {
    const perms = ['hooks:wp_nav_menu_items', 'hooks:comment_text'];
    const code = `module.exports = { register(ctx) {
      ctx.filters.on('wp_nav_menu_items', (links) => [...links, { label: 'Shop', href: '/shop' }, { label: 'Evil', href: 'javascript:alert(1)' }]);
      ctx.filters.on('comment_text', (t) => t.replace(/darn/g, '****') + ' <b>bold</b>');
    } };`;
    const zip = new AdmZip();
    zip.addFile('words/plugin.json', Buffer.from(JSON.stringify({ slug: 'words', name: 'words', version: '1.0.0', entry: 'index.cjs', permissions: perms })));
    zip.addFile('words/index.cjs', Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'words.zip');
    expect((await fetch(`${base}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: base, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/words/toggle', { grantedPermissions: perms })).status).toBe(200);

    const home = await (await fetch(`${base}/`)).text();
    expect(home).toContain('href="/shop"');
    expect(home).toContain('href="/"');
    expect(home).not.toContain('javascript:alert');

    const { post } = ((await (await send('POST', '/api/v1/content/post', { title: 'P', slug: 'p-f', status: 'published', contentBlocks: [] })).json()) as { data: { post: { id: string } } }).data;
    expect((await send('POST', '/api/v1/comments', { postId: post.id, authorName: 'Ann', authorEmail: 'ann@x.test', content: 'This darn thing' })).status).toBe(201);
    const page = await (await fetch(`${base}/post/p-f`)).text();
    expect(page).toContain('This **** thing');
    expect(page).not.toContain('<b>bold</b>');
  });
});
