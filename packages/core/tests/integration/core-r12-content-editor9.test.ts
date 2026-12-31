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
import { setMailTransport } from '../../src/server/services/email/mailer.js';

// Round 12: WP comment writing/moderation, WP menu + menu-item writing, and
// review-comment delete for the editor panel — stored data only, no migration.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

describe('core round 12 content/editor', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = async (method: string, path: string, body?: unknown, ck = cookie) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(ck ? { Cookie: ck } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r12-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async () => ({ sent: true }));
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send('POST', '/api/v1/setup/install', { siteTitle: 'R12', adminUsername: 'admin', adminEmail: 'a@r12.test', adminPassword: 'SuperSecret123!', databaseType: 'sqlite' }, '');
    expect([200, 201]).toContain(install.status);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'a@r12.test', password: 'SuperSecret123!' }),
    });
    expect(login.status).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  });

  afterAll(async () => {
    setMailTransport(null);
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('WP comments: create follows core moderation, moderate and delete need permission', async () => {
    const post = (await send('POST', '/wp-json/wp/v2/posts', { title: 'Commented', status: 'publish', content: '<p>Hi</p>' })).json;
    const draft = (await send('POST', '/wp-json/wp/v2/posts', { title: 'Secret draft', status: 'draft' })).json;

    // Anonymous create on a published post: held for moderation by default,
    // and the commenter's email is never echoed back.
    const created = await send('POST', '/wp-json/wp/v2/comments', {
      post: post.id, author_name: 'Reader One', author_email: 'reader@example.com', content: 'Nice post, thanks!',
    }, '');
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ post: post.id, author_name: 'Reader One', status: 'hold', parent: 0 });
    expect(created.json.content.rendered).toContain('Nice post');
    expect(JSON.stringify(created.json)).not.toContain('reader@example.com');
    const commentId = created.json.id as string;
    expect(commentId).toBeTruthy();

    // Validation and visibility: bad email, unknown post, and a draft the
    // visitor cannot read all refuse without revealing the draft.
    expect((await send('POST', '/wp-json/wp/v2/comments', { post: post.id, author_name: 'X', author_email: 'nope', content: 'hello there' }, '')).status).toBe(400);
    expect((await send('POST', '/wp-json/wp/v2/comments', { post: 999999, author_name: 'X', author_email: 'x@example.com', content: 'hello there' }, '')).status).toBe(404);
    expect((await send('POST', '/wp-json/wp/v2/comments', { post: draft.id, author_name: 'X', author_email: 'x@example.com', content: 'hello there' }, '')).status).toBe(404);
    // A reply needs an approved parent on the same post.
    expect((await send('POST', '/wp-json/wp/v2/comments', { post: post.id, parent: commentId, author_name: 'X', author_email: 'x@example.com', content: 'reply here' }, '')).status).toBe(400);

    // Moderation is permission-gated; unknown status is a 400.
    expect((await send('POST', `/wp-json/wp/v2/comments/${commentId}`, { status: 'approved' }, '')).status).toBe(401);
    expect((await send('POST', `/wp-json/wp/v2/comments/${commentId}`, { status: 'bogus' })).status).toBe(400);
    const approved = await send('PATCH', `/wp-json/wp/v2/comments/${commentId}`, { status: 'approved' });
    expect(approved.status).toBe(200);
    expect(approved.json.status).toBe('approved');
    // Core list agrees, and a reply under the approved comment now works.
    const core = await send('GET', '/api/v1/comments?status=approved');
    expect(core.json.data.items.map((c: Json) => c.id)).toContain(commentId);
    const reply = await send('POST', '/wp-json/wp/v2/comments', {
      post: post.id, parent: commentId, author_name: 'Reader Two', author_email: 'two@example.com', content: 'Agreed with this.',
    }, '');
    expect(reply.status).toBe(201);
    expect(reply.json.parent).toBe(commentId);

    // Edit by a moderator, then trash, then permanent delete only with force.
    const edited = await send('PUT', `/wp-json/wp/v2/comments/${commentId}`, { content: 'Edited by a moderator.' });
    expect(edited.json.content.rendered).toContain('Edited by a moderator');
    const trashed = await send('DELETE', `/wp-json/wp/v2/comments/${commentId}`);
    expect(trashed.status).toBe(200);
    expect(trashed.json.status).toBe('trash');
    const gone = await send('DELETE', `/wp-json/wp/v2/comments/${commentId}?force=true`);
    expect(gone.json.deleted).toBe(true);
    expect(gone.json.previous.id).toBe(commentId);
    expect((await send('DELETE', `/wp-json/wp/v2/comments/${commentId}?force=true`)).status).toBe(404);
  });

  it('WP menus and menu-items: writing maps onto the stored menu, validated', async () => {
    expect((await send('POST', '/wp-json/wp/v2/menus', { name: 'Anon menu' }, '')).status).toBe(401);
    expect((await send('POST', '/wp-json/wp/v2/menus', { name: 'Bad spot', locations: ['sidebar'] })).status).toBe(400);

    const created = await send('POST', '/wp-json/wp/v2/menus', { name: 'Main nav', slug: 'main-nav', locations: ['header'] });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ name: 'Main nav', slug: 'main-nav', locations: ['header'], auto_add: false });
    const menuId = created.json.id as string;
    expect((await send('POST', '/wp-json/wp/v2/menus', { name: 'Copy', slug: 'main-nav' })).status).toBe(400);

    const home = await send('POST', '/wp-json/wp/v2/menu-items', { menus: menuId, title: { raw: 'Home' }, url: '/', menu_order: 5 });
    expect(home.status).toBe(201);
    expect(home.json).toMatchObject({ menus: menuId, title: { rendered: 'Home' }, url: '/', menu_order: 0, parent: 0 });
    const about = await send('POST', '/wp-json/wp/v2/menu-items', { menus: menuId, title: 'About', url: '/about', menu_order: 0, parent: home.json.id });
    expect(about.status).toBe(201);
    expect(about.json.parent).toBe(home.json.id);
    // Unsafe links and a third level are refused, like the core menu rules.
    expect((await send('POST', '/wp-json/wp/v2/menu-items', { menus: menuId, title: 'Evil', url: 'javascript:alert(1)' })).status).toBe(400);
    expect((await send('POST', '/wp-json/wp/v2/menu-items', { menus: menuId, title: 'Deep', url: '/deep', parent: about.json.id })).status).toBe(400);
    expect((await send('POST', '/wp-json/wp/v2/menu-items', { menus: 'no-such-menu', title: 'Lost', url: '/lost' })).status).toBe(404);

    // Core menu read shows the same items, ordered by menu_order.
    const core = await send('GET', '/api/v1/menus');
    const stored = core.json.data.items.find((m: Json) => m.id === menuId);
    expect(stored).toMatchObject({ name: 'Main nav', location: 'header' });
    expect(stored.items.map((i: Json) => i.label)).toEqual(['About', 'Home']);

    // Item update + delete (force only), menu update + delete (force only).
    const moved = await send('PATCH', `/wp-json/wp/v2/menu-items/${home.json.id}`, { title: 'Start', menu_order: 0 });
    expect(moved.json).toMatchObject({ title: { rendered: 'Start' }, menu_order: 0 });
    expect((await send('DELETE', `/wp-json/wp/v2/menu-items/${about.json.id}`)).status).toBe(400);
    expect((await send('DELETE', `/wp-json/wp/v2/menu-items/${about.json.id}?force=true`)).json.deleted).toBe(true);

    const renamed = await send('POST', `/wp-json/wp/v2/menus/${menuId}`, { name: 'Top nav', locations: [] });
    expect(renamed.json).toMatchObject({ name: 'Top nav', locations: [] });
    expect((await send('DELETE', `/wp-json/wp/v2/menus/${menuId}`)).status).toBe(400);
    const deleted = await send('DELETE', `/wp-json/wp/v2/menus/${menuId}?force=true`);
    expect(deleted.json.deleted).toBe(true);
    expect(deleted.json.previous.id).toBe(menuId);
  });

  it('review comments can be deleted by their author, and only then', async () => {
    const post = (await send('POST', '/api/v1/content/post', {
      title: 'Review me', slug: 'review-me', status: 'draft',
      contentBlocks: [{ type: 'paragraph', attrs: { text: 'one' } }],
    })).json.data.post;
    const c1 = await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'Check the intro.' });
    expect(c1.status).toBe(201);
    const commentId = c1.json.data.comment.id as string;

    expect((await send('DELETE', `/api/v1/content/post/${post.id}/review-comments/${commentId}`, undefined, '')).status).toBe(401);
    expect((await send('DELETE', `/api/v1/content/post/${post.id}/review-comments/nope`)).status).toBe(404);
    const removed = await send('DELETE', `/api/v1/content/post/${post.id}/review-comments/${commentId}`);
    expect(removed.status).toBe(200);
    expect(removed.json.data.deletedId).toBe(commentId);
    const list = await send('GET', `/api/v1/content/post/${post.id}/review-comments`);
    expect(list.json.data.items).toHaveLength(0);
  });
});
