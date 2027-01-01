import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('core round 19 content/editor: find-replace, bulk visibility, menu duplicate, comment move, revision prune', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email: who, password: 'SuperSecret123!' });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const para = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text }] }];
  const create = async (who: string, body: Record<string, unknown>) => {
    const res = await send(who, 'POST', '/api/v1/content/post', { status: 'published', contentBlocks: para('Body'), ...body });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };
  const getPost = async (id: string) =>
    ((await (await send('owner', 'GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: Record<string, unknown> } }).data.post;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r19-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'R19', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
    await login('owner');
    await send('owner', 'POST', '/api/v1/users', { username: 'writer', email: 'writer@h.test', displayName: 'W', password: 'SuperSecret123!', roleId: 'contributor' });
    await login('writer');
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('find-replace changes words only: settings, addresses, tags and CSS of a block stay', async () => {
    const id = await create('owner', {
      title: 'Blocks',
      contentBlocks: [
        { type: 'callout', attrs: { variant: 'info', title: 'info desk' }, content: [{ type: 'text', text: 'info' }] },
        { type: 'hero', attrs: { title: 'info', ctaLabel: 'info', ctaUrl: '/info' } },
        { type: 'columns', attrs: { columns: 2, items: ['info left', 'right'] } },
        { type: 'form', attrs: { formSlug: 'info' } },
        { type: 'design', attrs: { id: 'info1', html: '<p class="info"><a href="/info">Our info page</a></p>', css: '.info{color:red}', project: { pages: [{ frames: [{ component: { attributes: { id: 'info' }, components: [{ type: 'textnode', content: 'Our info page' }] } }] }], styles: [{ selectors: ['info'] }] } } },
      ],
    });
    const res = await send('owner', 'POST', '/api/v1/tools/find-replace', { find: 'info', replace: 'a<b> & c', apply: true });
    expect(res.status).toBe(200);
    const [callout, hero, columns, form, design] = (await getPost(id)).contentBlocks as Array<{ attrs: Record<string, unknown>; content?: Array<{ text: string }> }>;
    expect(callout!.attrs).toEqual({ variant: 'info', title: 'a<b> & c desk' });
    expect(callout!.content![0]!.text).toBe('a<b> & c');
    expect(hero!.attrs).toEqual({ title: 'a<b> & c', ctaLabel: 'a<b> & c', ctaUrl: '/info' });
    expect(columns!.attrs.items).toEqual(['a<b> & c left', 'right']);
    expect(form!.attrs.formSlug).toBe('info');
    expect(design!.attrs.html).toBe('<p class="info"><a href="/info">Our a&lt;b&gt; &amp; c page</a></p>');
    expect(design!.attrs.css).toContain('.info');
    const project = JSON.stringify(design!.attrs.project);
    expect(project).toContain('"id":"info"');
    expect(project).toContain('"selectors":["info"]');
    expect(project).toContain('Our a&lt;b&gt; &amp; c page');
  });

  it('find-replace previews without writing, then applies to title/excerpt/blocks but never URLs or trash', async () => {
    const a = await create('owner', {
      title: 'OldBrand launch',
      excerpt: 'OldBrand excerpt',
      contentBlocks: [
        { type: 'paragraph', content: [{ type: 'text', text: 'OldBrand and oldbrand and OldBrands' }] },
        { type: 'button', label: 'OldBrand site', url: 'https://oldbrand.example/OldBrand' },
      ],
    });
    const trashed = await create('owner', { title: 'OldBrand trashed', status: 'trash' });

    const preview = await send('owner', 'POST', '/api/v1/tools/find-replace', { find: 'OldBrand', replace: 'NewBrand' });
    expect(preview.status).toBe(200);
    const pv = (await preview.json()) as { data: { applied: boolean; replacements: number; posts: Array<{ id: string; count: number }> } };
    expect(pv.data.applied).toBe(false);
    // title 1 + excerpt 1 + paragraph 1 (case-sensitive, OldBrands contains it) + button label 1; URL untouched
    expect(pv.data.posts.find((p) => p.id === a)?.count).toBe(5);
    expect(pv.data.posts.some((p) => p.id === trashed)).toBe(false);
    expect((await getPost(a)).title).toBe('OldBrand launch');

    const whole = (await (await send('owner', 'POST', '/api/v1/tools/find-replace', { find: 'OldBrand', replace: 'NewBrand', wholeWord: true })).json()) as typeof pv;
    expect(whole.data.posts.find((p) => p.id === a)?.count).toBe(4);

    const applied = (await (await send('owner', 'POST', '/api/v1/tools/find-replace', { find: 'OldBrand', replace: 'NewBrand', apply: true })).json()) as typeof pv;
    expect(applied.data.applied).toBe(true);
    const post = await getPost(a);
    expect(post.title).toBe('NewBrand launch');
    expect(post.excerpt).toBe('NewBrand excerpt');
    const blocksJson = JSON.stringify(post.contentBlocks);
    expect(blocksJson).toContain('NewBrand and oldbrand and NewBrands');
    expect(blocksJson).toContain('https://oldbrand.example/OldBrand');
    expect((await getPost(trashed)).title).toBe('OldBrand trashed');

    // The version before the change can be brought back, and search follows the new words.
    const revisions = (await (await send('owner', 'GET', `/api/v1/content/post/${a}/revisions`)).json()) as { data: { items: Array<{ title: string }> } };
    expect(revisions.data.items[0]?.title).toBe('OldBrand launch');
    const found = async (q: string) => await (await send('', 'GET', `/api/v1/search?q=${q}`)).text();
    expect(await found('NewBrand')).toContain('NewBrand launch');

    expect((await send('writer', 'POST', '/api/v1/tools/find-replace', { find: 'x', replace: 'y' })).status).toBe(403);
    expect((await send('owner', 'POST', '/api/v1/tools/find-replace', { find: 'same', replace: 'same' })).status).toBe(400);
    expect((await send('owner', 'POST', '/api/v1/tools/find-replace', { find: '', replace: 'y' })).status).toBe(400);
  });

  it('bulk visibility sets public/members, clears a post password, refuses password and trash per item', async () => {
    const a = await create('owner', { title: 'Vis A' });
    const locked = await create('owner', { title: 'Vis locked', visibility: 'password', password: 'secret-pass-1' });
    const trashed = await create('owner', { title: 'Vis trash', status: 'trash' });

    const res = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'visibility', visibility: 'members', ids: [a, locked, trashed] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> } };
    expect(body.data.ok).toBe(2);
    expect(body.data.results.find((r) => r.id === trashed)?.ok).toBe(false);
    expect((await getPost(a)).visibility).toBe('members');
    expect((await getPost(locked)).visibility).toBe('members');

    const back = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'visibility', visibility: 'public', ids: [a] })).json()) as typeof body;
    expect(back.data.ok).toBe(1);
    expect((await getPost(a)).visibility).toBe('public');

    expect((await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'visibility', visibility: 'password', ids: [a] })).status).toBe(400);
    expect((await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'visibility', ids: [a] })).status).toBe(400);
  });

  it('menu duplicate copies items, takes no location, and 404s/403s correctly', async () => {
    const created = await send('owner', 'POST', '/api/v1/menus', {
      name: 'Main nav',
      location: 'header',
      items: [
        { id: 'm1', label: 'Home', type: 'custom', url: '/' },
        { id: 'm2', label: 'About', type: 'custom', url: '/about', parentId: 'm1' },
      ],
    });
    expect(created.status).toBe(201);
    const menuId = ((await created.json()) as { data: { id: string } }).data.id;

    const dup = await send('owner', 'POST', `/api/v1/menus/${menuId}/duplicate`);
    expect(dup.status).toBe(201);
    const dupBody = (await dup.json()) as { data: { id: string; name: string; location: string; items: unknown[] } };
    expect(dupBody.data.id).not.toBe(menuId);
    expect(dupBody.data.name).toContain('Main nav');
    expect(dupBody.data.location).toBe('none');
    expect(dupBody.data.items).toHaveLength(2);

    const list = (await (await send('owner', 'GET', '/api/v1/menus')).json()) as { data: { items: Array<{ id: string; location: string }> } };
    expect(list.data.items.find((m) => m.id === menuId)?.location).toBe('header');
    expect((await send('owner', 'POST', '/api/v1/menus/nope/duplicate')).status).toBe(404);
    expect((await send('writer', 'POST', `/api/v1/menus/${menuId}/duplicate`)).status).toBe(403);
  });

  it('says which menu item is wrong, and why', async () => {
    const why = async (item: object) => {
      const res = await send('owner', 'POST', '/api/v1/menus', { name: 'Wrong', items: [{ id: 'a', label: 'Home', url: '/' }, { id: 'b', label: 'Shop', ...item }] });
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: { message: string } }).error.message;
    };
    expect(await why({ label: '', url: '/x' })).toBe('Menu item 2: Label is required.');
    expect(await why({ url: '' })).toMatch(/^Menu item 2: Custom links need a URL/);
    expect(await why({ url: 'javascript:alert(1)' })).toMatch(/^Menu item 2: Menu links must be/);
  });

  it('comment move carries the thread, detaches a moved reply, and refuses trash/unknown targets', async () => {
    const from = await create('owner', { title: 'Comment from' });
    const to = await create('owner', { title: 'Comment to' });
    const trashPost = await create('owner', { title: 'Comment trash', status: 'trash' });
    const comment = async (postId: string, content: string, parentId?: string) => {
      const res = await send('owner', 'POST', '/api/v1/comments', { postId, authorName: 'Owner', authorEmail: 'owner@h.test', content, ...(parentId ? { parentId } : {}) });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { id: string } }).data.id;
    };
    const parent = await comment(from, 'Parent comment here');
    // Approve so a reply is allowed, then reply.
    await send('owner', 'PATCH', `/api/v1/comments/${parent}`, { status: 'approved' });
    const reply = await comment(from, 'Reply comment here', parent);
    const lone = await comment(from, 'Lone reply target');
    await send('owner', 'PATCH', `/api/v1/comments/${lone}`, { status: 'approved' });
    const loneReply = await comment(from, 'Reply that moves alone', lone);

    const moved = await send('owner', 'POST', `/api/v1/comments/${parent}/move`, { postId: to });
    expect(moved.status).toBe(200);
    const movedBody = (await moved.json()) as { data: { id: string; postId: string; movedReplies: number } };
    expect(movedBody.data.postId).toBe(to);
    expect(movedBody.data.movedReplies).toBe(1);

    const listTo = (await (await send('owner', 'GET', `/api/v1/comments?postId=${to}`)).json()) as { data: { items: Array<{ id: string; parentId: string | null }> } };
    expect(listTo.data.items.map((c) => c.id).sort()).toEqual([parent, reply].sort());
    expect(listTo.data.items.find((c) => c.id === reply)?.parentId).toBe(parent);

    const movedReply = await send('owner', 'POST', `/api/v1/comments/${loneReply}/move`, { postId: to });
    expect(movedReply.status).toBe(200);
    const listTo2 = (await (await send('owner', 'GET', `/api/v1/comments?postId=${to}`)).json()) as typeof listTo;
    expect(listTo2.data.items.find((c) => c.id === loneReply)?.parentId).toBeNull();

    expect((await send('owner', 'POST', `/api/v1/comments/${lone}/move`, { postId: trashPost })).status).toBe(400);
    expect((await send('owner', 'POST', `/api/v1/comments/${lone}/move`, { postId: 'nope' })).status).toBe(404);
    expect((await send('owner', 'POST', '/api/v1/comments/nope/move', { postId: to })).status).toBe(404);
    expect((await send('writer', 'POST', `/api/v1/comments/${lone}/move`, { postId: to })).status).toBe(403);
  });

  it('revision prune keeps the newest N and validates keep', async () => {
    const id = await create('owner', { title: 'Rev prune' });
    for (const title of ['Rev prune 2', 'Rev prune 3', 'Rev prune 4']) {
      const res = await send('owner', 'PATCH', `/api/v1/content/post/${id}`, { title });
      expect(res.status).toBe(200);
    }
    const before = (await (await send('owner', 'GET', `/api/v1/content/post/${id}/revisions`)).json()) as { data: { items: unknown[] } };
    expect(before.data.items.length).toBeGreaterThanOrEqual(3);

    const pruned = await send('owner', 'POST', `/api/v1/content/post/${id}/revisions/prune`, { keep: 1 });
    expect(pruned.status).toBe(200);
    const body = (await pruned.json()) as { data: { kept: number; deleted: number } };
    expect(body.data.kept).toBe(1);
    expect(body.data.deleted).toBe(before.data.items.length - 1);
    const after = (await (await send('owner', 'GET', `/api/v1/content/post/${id}/revisions`)).json()) as typeof before;
    expect(after.data.items).toHaveLength(1);

    expect((await send('owner', 'POST', `/api/v1/content/post/${id}/revisions/prune`, { keep: 0 })).status).toBe(400);
    expect((await send('owner', 'POST', '/api/v1/content/post/nope/revisions/prune', { keep: 1 })).status).toBe(404);
  });
});
