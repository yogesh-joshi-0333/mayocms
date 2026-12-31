import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { taxonomies } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { setMailTransport } from '../../src/server/services/email/mailer.js';
import { runDueReminders } from '../../src/server/services/content/due-reminders.js';

// Round 11: WP custom-taxonomy terms, revisions/autosaves, menus, wider
// settings, and editorial due-date reminders — all on stored data, no migration.
describe('core round 11 content/editor', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const sent: Array<{ to: string; subject: string }> = [];
  const send = (method: string, path: string, body?: unknown, ck = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: ck },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (res: Response) => (await res.json()) as Record<string, any>;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r11-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (msg) => { sent.push({ to: msg.to, subject: msg.subject }); return { sent: true }; });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send('POST', '/api/v1/setup/install', { siteTitle: 'R11', adminUsername: 'admin', adminEmail: 'a@r11.test', adminPassword: 'SuperSecret123!', databaseType: 'sqlite' }, '');
    expect([200, 201]).toContain(install.status);
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@r11.test', password: 'SuperSecret123!' }, '');
    expect(login.status).toBe(200);
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    adminId = (await json(await send('GET', '/api/v1/auth/me'))).data.user.id;
    const { db } = getDatabase(process.env.DATABASE_PATH);
    await execRun(db.insert(taxonomies).values({ id: randomUUID(), slug: 'genre', name: 'Genres', hierarchical: true, createdAt: new Date().toISOString() }));
  });

  afterAll(async () => {
    setMailTransport(null);
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('custom taxonomy terms: full WP CRUD with validation, post assignment round-trips', async () => {
    const created = await send('POST', '/wp-json/wp/v2/genre', { name: 'Science Fiction', description: 'SF' });
    expect(created.status).toBe(201);
    const term = await json(created);
    expect(term).toMatchObject({ name: 'Science Fiction', slug: 'science-fiction', taxonomy: 'genre', count: 0, parent: 0 });

    // Slug clash and bad parent are 400s, not 500s or silent ignores.
    const clash = await send('POST', '/wp-json/wp/v2/genre', { name: 'Again', slug: 'science-fiction' });
    expect(clash.status).toBe(400);
    expect((await json(clash)).code).toBe('term_exists');
    expect((await send('POST', '/wp-json/wp/v2/genre', { name: 'Orphan', parent: 999999 })).status).toBe(400);
    expect((await send('POST', '/wp-json/wp/v2/genre', { name: 'Anon' }, '')).status).toBe(401);

    const child = await json(await send('POST', '/wp-json/wp/v2/genre', { name: 'Space Opera', parent: term.id }));
    expect(child.parent).toBe(term.id);
    const list = await json(await send('GET', '/wp-json/wp/v2/genre?per_page=100', undefined, ''));
    expect(list.map((t: any) => t.slug)).toContain('space-opera');

    const post = await json(await send('POST', '/wp-json/wp/v2/posts', { title: 'Dune notes', status: 'publish', genre: [term.id, child.id] }));
    expect(post.genre).toEqual(expect.arrayContaining([term.id, child.id]));
    const single = await json(await send('GET', `/wp-json/wp/v2/posts/${post.id}`, undefined, ''));
    expect(single.genre).toEqual(expect.arrayContaining([term.id, child.id]));
    const after = await json(await send('GET', `/wp-json/wp/v2/genre/${term.id}`, undefined, ''));
    expect(after.count).toBe(1);

    // Update + cycle refusal + delete reparents children and unlinks posts.
    const renamed = await json(await send('POST', `/wp-json/wp/v2/genre/${term.id}`, { name: 'Sci-Fi' }));
    expect(renamed.name).toBe('Sci-Fi');
    expect((await send('POST', `/wp-json/wp/v2/genre/${term.id}`, { parent: child.id })).status).toBe(400);
    expect((await send('DELETE', `/wp-json/wp/v2/genre/${term.id}`)).status).toBe(400);
    const deleted = await json(await send('DELETE', `/wp-json/wp/v2/genre/${term.id}?force=true`));
    expect(deleted.deleted).toBe(true);
    const childAfter = await json(await send('GET', `/wp-json/wp/v2/genre/${child.id}`, undefined, ''));
    expect(childAfter.parent).toBe(0);
    expect((await send('GET', `/wp-json/wp/v2/genre/${term.id}`, undefined, '')).status).toBe(404);
    // Unknown taxonomy still 404s (no model shadow).
    expect((await send('GET', '/wp-json/wp/v2/no-such-taxonomy', undefined, '')).status).toBe(404);
  });

  it('WP revisions list/single/delete and autosaves are owner-scoped', async () => {
    const post = await json(await send('POST', '/wp-json/wp/v2/posts', { title: 'Rev post', content: '<p>One</p>' }));
    await send('POST', `/wp-json/wp/v2/posts/${post.id}`, { title: 'Rev post 2', content: '<p>Two</p>' });
    const revsRes = await send('GET', `/wp-json/wp/v2/posts/${post.id}/revisions`);
    expect(revsRes.status).toBe(200);
    const revs = await json(revsRes);
    expect(revs.length).toBe(1);
    expect(revs[0]).toMatchObject({ parent: post.id, title: { rendered: 'Rev post' } });
    expect(revs[0].content.rendered).toContain('One');
    const one = await json(await send('GET', `/wp-json/wp/v2/posts/${post.id}/revisions/${revs[0].id}`));
    expect(one.id).toBe(revs[0].id);
    expect((await send('GET', `/wp-json/wp/v2/posts/${post.id}/revisions`, undefined, '')).status).toBe(401);

    const auto = await send('POST', `/wp-json/wp/v2/posts/${post.id}/autosaves`, { title: 'Draft title', content: '<p>Autosaved</p>' });
    expect(auto.status).toBe(201);
    const autos = await json(await send('GET', `/wp-json/wp/v2/posts/${post.id}/autosaves`));
    expect(autos.length).toBe(1);
    expect(autos[0].title.rendered).toBe('Draft title');
    expect(autos[0].content.rendered).toContain('Autosaved');
    // Autosave never touches the post itself.
    const still = await json(await send('GET', `/wp-json/wp/v2/posts/${post.id}?context=edit`));
    expect(still.title.raw).toBe('Rev post 2');

    const del = await json(await send('DELETE', `/wp-json/wp/v2/posts/${post.id}/revisions/${revs[0].id}?force=true`));
    expect(del.deleted).toBe(true);
    expect((await json(await send('GET', `/wp-json/wp/v2/posts/${post.id}/revisions`))).length).toBe(0);
  });

  it('WP menus, menu-locations, menu-items and wider settings', async () => {
    const menu = await json(await send('POST', '/api/v1/menus', {
      name: 'Main', location: 'header',
      items: [
        { id: 'a', label: 'Home', type: 'custom', url: '/' },
        { id: 'b', label: 'About', type: 'custom', url: '/about', parentId: 'a' },
      ],
    }));
    expect(menu.data.id).toBeTruthy();
    const menus = await json(await send('GET', '/wp-json/wp/v2/menus'));
    expect(menus[0]).toMatchObject({ name: 'Main', slug: expect.any(String), locations: ['header'] });
    const locations = await json(await send('GET', '/wp-json/wp/v2/menu-locations', undefined, ''));
    expect(locations.header).toMatchObject({ name: 'Header', menu: menus[0].id });
    const items = await json(await send('GET', `/wp-json/wp/v2/menu-items?menus=${menus[0].id}`));
    expect(items.length).toBe(2);
    expect(items[0]).toMatchObject({ title: { rendered: 'Home' }, url: '/', parent: 0, menu_order: 1 });
    expect(items[1].parent).toBe(items[0].id);
    expect((await send('GET', '/wp-json/wp/v2/menus', undefined, '')).status).toBe(401);

    const settings = await json(await send('GET', '/wp-json/wp/v2/settings'));
    expect(settings).toMatchObject({ title: 'R11', timezone_string: expect.any(String), date_format: expect.any(String) });
    const updated = await json(await send('POST', '/wp-json/wp/v2/settings', { timezone_string: 'Asia/Kolkata', posts_per_page: 25 }));
    expect(updated).toMatchObject({ timezone_string: 'Asia/Kolkata', posts_per_page: 25 });
    expect((await send('POST', '/wp-json/wp/v2/settings', { timezone_string: 'Not/AZone' })).status).toBe(400);
    expect((await send('POST', '/wp-json/wp/v2/settings', { posts_per_page: 500 })).status).toBe(400);
  });

  it('due-date reminder emails the assignee once per due date', async () => {
    const made = await json(await send('POST', '/api/v1/content/post', { title: 'Due soon', slug: 'due-soon', status: 'draft', contentBlocks: [] }));
    const postId = made.data.post.id;
    const dueAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
    expect((await send('PUT', `/api/v1/content/post/${postId}/assignment`, { assigneeId: adminId, dueAt })).status).toBe(200);
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const first = await runDueReminders(db);
    expect(first.reminded).toBe(1);
    expect(sent.some((m) => m.to === 'a@r11.test' && m.subject.includes('Due soon'))).toBe(true);
    const second = await runDueReminders(db);
    expect(second.reminded).toBe(0);
    // A new due date earns a new reminder.
    const due2 = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    await send('PUT', `/api/v1/content/post/${postId}/assignment`, { assigneeId: adminId, dueAt: due2 });
    expect((await runDueReminders(db)).reminded).toBe(1);
  });
});
