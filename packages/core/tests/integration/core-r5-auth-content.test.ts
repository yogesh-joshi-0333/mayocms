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
import { runCli } from '../../src/server/cli.js';
import { getPublishedPostsByAuthor } from '../../src/server/services/content/public-content-service.js';
import { feedDocument } from '../../src/server/services/content/feed.js';

// Round 5 leftovers: CLI identity matching + app-password revocation,
// users role filter, avatar self-service, author/feed case, WP term writes.
describe('core round 5 auth/content leftovers', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r5-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send('POST', '/api/v1/setup/install', {
      siteTitle: 'R5', adminUsername: 'Admin', adminEmail: 'a@r5.test', adminPassword: 'Password123!',
    });
    expect(install.status).toBeLessThan(300);
    cookie = (install.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    if (!cookie) {
      const login = await send('POST', '/api/v1/auth/login', { email: 'Admin', password: 'Password123!' });
      cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    }
    expect(cookie).not.toBe('');
    for (const [username, roleId] of [['MixedCase', 'author'], ['eddie', 'editor']] as const) {
      const res = await send('POST', '/api/v1/users', {
        username, email: `${username.toLowerCase()}@r5.test`, displayName: username, password: 'Password123!', roleId,
      });
      expect(res.status).toBe(201);
    }
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('filters the user list by role and refuses a junk role value', async () => {
    const authors = (await (await send('GET', '/api/v1/users?role=author')).json()) as { data: { items: { username: string }[]; total: number } };
    expect(authors.data.items.map((u) => u.username)).toEqual(['MixedCase']);
    expect(authors.data.total).toBe(1);
    const both = (await (await send('GET', '/api/v1/users?role=editor&search=ed')).json()) as { data: { total: number } };
    expect(both.data.total).toBe(1);
    expect((await send('GET', '/api/v1/users?role=Bad%20Role!')).status).toBe(400);
    const none = (await (await send('GET', '/api/v1/users?role=no-such-role')).json()) as { data: { total: number } };
    expect(none.data.total).toBe(0);
  });

  it('lets a signed-in user set and clear an avatar, refusing unsafe URLs', async () => {
    const ok = await send('PATCH', '/api/v1/auth/profile', { avatarUrl: 'https://cdn.example.test/me.png' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { data: { user: { avatarUrl: string } } }).data.user.avatarUrl).toBe('https://cdn.example.test/me.png');
    expect((await send('PATCH', '/api/v1/auth/profile', { avatarUrl: '/uploads/me.png' })).status).toBe(200);
    for (const bad of ['javascript:alert(1)', 'data:image/png;base64,x', '//evil.example.test/x.png', 'http://insecure.example.test/x.png']) {
      expect((await send('PATCH', '/api/v1/auth/profile', { avatarUrl: bad })).status).toBe(400);
    }
    const cleared = await send('PATCH', '/api/v1/auth/profile', { avatarUrl: null });
    expect(((await cleared.json()) as { data: { user: { avatarUrl: string | null } } }).data.user.avatarUrl).toBeNull();
  });

  it('finds the author archive and feed in any letter case', async () => {
    const archive = await getPublishedPostsByAuthor('mixedcase');
    expect(archive.author?.username).toBe('MixedCase');
    const feed = await feedDocument(baseUrl, 'R5', '', 'json', { kind: 'author', username: 'MIXEDCASE' }, '/author/MixedCase/feed.json');
    expect(feed).not.toBeNull();
  });

  it('updates and deletes WP categories/tags by id, with guards', async () => {
    const created = await send('POST', '/wp-json/wp/v2/categories', { name: 'News', slug: 'news' });
    expect(created.status).toBe(201);
    const term = (await created.json()) as { id: number };
    expect(term.id).toBeGreaterThan(0);

    const single = await send('GET', `/wp-json/wp/v2/categories/${term.id}`);
    expect(single.status).toBe(200);
    expect(((await single.json()) as { slug: string }).slug).toBe('news');

    const renamed = await send('POST', `/wp-json/wp/v2/categories/${term.id}`, { name: 'Daily News', description: 'All of it' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: 'Daily News', description: 'All of it', slug: 'news' });

    // Slug clash and a tag parent are plain 400s, not 500s.
    const other = (await (await send('POST', '/wp-json/wp/v2/categories', { name: 'Sport', slug: 'sport' })).json()) as { id: number };
    expect((await send('POST', `/wp-json/wp/v2/categories/${other.id}`, { slug: 'news' })).status).toBe(400);
    const tag = (await (await send('POST', '/wp-json/wp/v2/tags', { name: 'Hot', slug: 'hot' })).json()) as { id: number };
    expect(tag.id).toBeGreaterThan(0);
    expect((await send('POST', `/wp-json/wp/v2/tags/${tag.id}`, { parent: other.id })).status).toBe(400);
    // A category cannot become its own parent.
    expect((await send('POST', `/wp-json/wp/v2/categories/${term.id}`, { parent: term.id })).status).toBe(400);

    // Visitor cannot write; unknown id is 404; delete needs force=true.
    const visitor = await fetch(`${baseUrl}/wp-json/wp/v2/categories/${term.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ name: 'Hacked' }),
    });
    expect([401, 403]).toContain(visitor.status);
    expect((await send('GET', '/wp-json/wp/v2/categories/999999')).status).toBe(404);
    expect((await send('DELETE', `/wp-json/wp/v2/categories/${other.id}`)).status).toBe(400);
    const deleted = await send('DELETE', `/wp-json/wp/v2/categories/${other.id}?force=true`);
    expect(deleted.status).toBe(200);
    expect(((await deleted.json()) as { deleted: boolean }).deleted).toBe(true);
    expect((await send('GET', `/wp-json/wp/v2/categories/${other.id}`)).status).toBe(404);
  });

  it('CLI reset matches any letter case and ends application passwords', async () => {
    const ap = await send('POST', '/api/v1/auth/app-passwords', { name: 'cli-test', password: 'Password123!' });
    expect(ap.status).toBe(201);
    const apJson = (await ap.json()) as { data: { token: string } };
    const basic = { Authorization: `Basic ${Buffer.from(`Admin:${apJson.data.token}`).toString('base64')}` };
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: basic })).status).toBe(200);

    const out = await runCli(['user:reset-password', 'admin', 'NewPassword999!'], {
      baseDir: siteDir, dbPath: join(siteDir, 'data', 'mayo.db'),
    });
    expect(out).toContain('Password reset');
    // The application password died with the reset, like the emailed link.
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: basic })).status).toBe(401);
    // reset-2fa / unlock also match any case.
    await expect(runCli(['user:reset-2fa', 'ADMIN'], { baseDir: siteDir, dbPath: join(siteDir, 'data', 'mayo.db') })).resolves.toContain('Two-factor');
    await expect(runCli(['user:unlock', 'aDmIn'], { baseDir: siteDir, dbPath: join(siteDir, 'data', 'mayo.db') })).resolves.toContain('cleared');
  });
});
