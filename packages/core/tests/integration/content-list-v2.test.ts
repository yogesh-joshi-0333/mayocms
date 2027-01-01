import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { posts } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { parseTrashRetentionDays, purgeExpiredTrash } from '../../src/server/services/content/scheduler.js';

// Phase 4 (#54/#56): content list sort/filters, bulk author/terms, trash purge.
describe('content list v2', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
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
    const me = (await (await send(who, 'GET', '/api/v1/auth/me')).json()) as { data: { user: { id: string } } };
    ids[who] = me.data.user.id;
  };
  const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }];
  const create = async (who: string, title: string, extra: Record<string, unknown> = {}) => {
    const res = await send(who, 'POST', '/api/v1/content/post', { title, status: 'draft', contentBlocks: blocks, ...extra });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };
  type List = { data: { items: Array<{ id: string; title: string; author: { id: string } }>; pagination: { total: number }; sort?: { field: string; order: string } } };
  const list = async (query: string) => {
    const res = await send('owner', 'GET', `/api/v1/content/post?status=all&summary=1&limit=100&${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as List;
  };
  const titles = (l: List) => l.data.items.map((i) => i.title);

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-list-v2-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'List', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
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

  it('the All list and its count leave out what is in the trash', async () => {
    const id = await create('owner', 'Thrown away');
    const count = async () => ((await (await send('owner', 'GET', '/api/v1/content/post/counts')).json()) as { data: { all: number; trash: number } }).data;
    const before = await count();
    expect((await send('owner', 'PATCH', `/api/v1/content/post/${id}`, { status: 'trash' })).status).toBe(200);
    expect(titles(await list(''))).not.toContain('Thrown away');
    expect(await count()).toMatchObject({ all: before.all - 1, trash: before.trash + 1 });
    const trash = (await (await send('owner', 'GET', '/api/v1/content/post?status=trash')).json()) as List;
    expect(titles(trash)).toContain('Thrown away');
  });

  it('sorts by title case-insensitively and echoes the sort', async () => {
    await create('owner', 'Banana sort');
    await create('owner', 'apple sort');
    await create('owner', 'Cherry sort');
    const asc = await list('search=sort&sort=title&order=asc');
    expect(titles(asc)).toEqual(['apple sort', 'Banana sort', 'Cherry sort']);
    expect(asc.data.sort).toEqual({ field: 'title', order: 'asc' });
    const desc = await list('search=sort&sort=title&order=desc');
    expect(titles(desc)).toEqual(['Cherry sort', 'Banana sort', 'apple sort']);
  });

  it('filters by author, term, parent, sticky and date range', async () => {
    const termRes = await send('owner', 'POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' });
    const termId = ((await termRes.json()) as { data: { term: { id: string } } }).data.term.id;
    const parent = await create('owner', 'Parent item');
    const child = await create('writer', 'Child item', { parentId: parent, isSticky: true, termIds: [termId] });
    await create('owner', 'Plain item');

    expect(titles(await list(`authorId=${ids.writer}`))).toEqual(['Child item']);
    expect(titles(await list(`termId=${termId}`))).toEqual(['Child item']);
    expect(titles(await list(`parentId=${parent}`))).toEqual(['Child item']);
    expect(titles(await list('parentId=root&search=item'))).toEqual(expect.arrayContaining(['Parent item', 'Plain item']));
    expect(titles(await list('parentId=root&search=item'))).not.toContain('Child item');
    expect(titles(await list('sticky=1'))).toEqual(['Child item']);
    expect(titles(await list('sticky=0&search=item'))).not.toContain('Child item');

    const { db } = getDatabase(process.env.DATABASE_PATH!);
    await execRun(db.update(posts).set({ createdAt: '2026-01-15T10:00:00.000Z' }).where(eq(posts.id, child)));
    expect(titles(await list('from=2026-01-01&to=2026-01-31'))).toEqual(['Child item']);
    expect(titles(await list('from=2026-02-01&search=Child'))).toEqual([]);
  });

  it('search treats % and _ as literal characters', async () => {
    await create('owner', '100% sure');
    await create('owner', '1000 sure');
    expect(titles(await list(`search=${encodeURIComponent('100%')}`))).toEqual(['100% sure']);
  });

  it('refuses unknown filter values instead of silently returning everything or nothing', async () => {
    for (const q of ['status=bogus', 'sort=password', 'order=sideways', 'sticky=maybe', 'locale=not a locale!', 'from=not-a-date', 'from=2026-02-01&to=2026-01-01']) {
      const res = await send('owner', 'GET', `/api/v1/content/post?${q}`);
      expect(res.status, q).toBe(400);
      // Shared list contract (task 140): details carry path, code and message.
      const body = (await res.json()) as { error: { details: Array<{ path: string; code?: string; message: string }> } };
      expect(body.error.details[0]?.code, q).toBeTruthy();
      expect(body.error.details[0]?.message, q).toBeTruthy();
    }
    const sort = await send('owner', 'GET', '/api/v1/content/post?sort=password');
    const sortBody = (await sort.json()) as { error: { details: Array<{ path: string; code: string }> } };
    expect(sortBody.error.details[0]).toMatchObject({ path: 'sort', code: 'unknown_sort' });
  });

  it('list answers carry meta.pagination like the other shared lists (task 140)', async () => {
    const res = await send('owner', 'GET', '/api/v1/content/post?status=all&limit=2&page=1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { pagination: { total: number; page: number; limit: number; totalPages: number } };
      meta: { pagination?: { total: number; page: number; limit: number; totalPages: number } };
    };
    expect(body.meta.pagination).toEqual(body.data.pagination);
  });

  it('bulk author: editor reassigns, contributor may not, unknown author refused', async () => {
    const mine = await create('writer', 'Reassign me');
    const denied = await send('writer', 'POST', '/api/v1/content/post/bulk', { action: 'author', ids: [mine], authorId: ids.owner });
    expect(denied.status).toBe(403);
    const unknown = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'author', ids: [mine], authorId: 'no-such-user' });
    expect(unknown.status).toBe(400);
    const missing = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'author', ids: [mine] });
    expect(missing.status).toBe(400);
    const ok = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'author', ids: [mine], authorId: ids.owner })).json()) as { data: { ok: number } };
    expect(ok.data.ok).toBe(1);
    expect(titles(await list(`authorId=${ids.owner}&search=Reassign`))).toEqual(['Reassign me']);
  });

  it('bulk add/remove terms is idempotent and refuses unknown terms', async () => {
    const termRes = await send('owner', 'POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Bulked', slug: 'bulked' });
    const termId = ((await termRes.json()) as { data: { term: { id: string } } }).data.term.id;
    const a = await create('owner', 'Tag A');
    const b = await create('owner', 'Tag B');
    const bad = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'add-terms', ids: [a], termIds: ['no-such-term'] });
    expect(bad.status).toBe(400);
    for (let i = 0; i < 2; i++) {
      const res = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'add-terms', ids: [a, b], termIds: [termId] })).json()) as { data: { ok: number; failed: number } };
      expect(res.data).toMatchObject({ ok: 2, failed: 0 });
    }
    const tagged = await list(`termId=${termId}`);
    expect(tagged.data.pagination.total).toBe(2);
    const removed = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'remove-terms', ids: [a], termIds: [termId] })).json()) as { data: { ok: number } };
    expect(removed.data.ok).toBe(1);
    expect(titles(await list(`termId=${termId}`))).toEqual(['Tag B']);
  });

  it('bulk terms obey the post-status save rule: contributor cannot change own published post', async () => {
    const termRes = await send('owner', 'POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Guarded', slug: 'guarded' });
    const termId = ((await termRes.json()) as { data: { term: { id: string } } }).data.term.id;
    const published = await create('writer', 'Writer published');
    await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'publish', ids: [published] });
    const denied = (await (await send('writer', 'POST', '/api/v1/content/post/bulk', { action: 'add-terms', ids: [published], termIds: [termId] })).json()) as { data: { ok: number; results: Array<{ ok: boolean }> } };
    expect(denied.data.ok).toBe(0);
    expect(denied.data.results[0]?.ok).toBe(false);
    expect(titles(await list(`termId=${termId}`))).toEqual([]);
    const draft = await create('writer', 'Writer draft terms');
    const allowed = (await (await send('writer', 'POST', '/api/v1/content/post/bulk', { action: 'add-terms', ids: [draft], termIds: [termId] })).json()) as { data: { ok: number } };
    expect(allowed.data.ok).toBe(1);
    expect(titles(await list(`termId=${termId}`))).toEqual(['Writer draft terms']);
  });

  it('trash purge: 30 days by default, options 7/30/90/never, only old trash is deleted', async () => {
    expect(parseTrashRetentionDays(undefined)).toBe(30);
    expect(parseTrashRetentionDays('0')).toBe(0);
    expect(parseTrashRetentionDays('7')).toBe(7);
    expect(parseTrashRetentionDays('30')).toBe(30);
    expect(parseTrashRetentionDays('90')).toBe(90);
    expect(parseTrashRetentionDays('14')).toBe(30);
    expect(parseTrashRetentionDays('-5')).toBe(30);
    expect(parseTrashRetentionDays('99999')).toBe(30);

    const oldTrash = await create('owner', 'Old trash');
    const newTrash = await create('owner', 'New trash');
    const oldDraft = await create('owner', 'Old draft');
    await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [oldTrash, newTrash] });
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    await execRun(db.update(posts).set({ updatedAt: longAgo }).where(eq(posts.id, oldTrash)));
    await execRun(db.update(posts).set({ updatedAt: longAgo }).where(eq(posts.id, oldDraft)));

    // Default settings answer 30; an unsupported value is refused; never (0) purges nothing.
    const defaults = (await (await send('owner', 'GET', '/api/v1/settings')).json()) as { data: { trashRetentionDays: number } };
    expect(defaults.data.trashRetentionDays).toBe(30);
    expect((await send('owner', 'PATCH', '/api/v1/settings', { trashRetentionDays: 14 })).status).toBe(422);
    expect((await send('owner', 'PATCH', '/api/v1/settings', { trashRetentionDays: 0 })).status).toBe(200);
    expect(await purgeExpiredTrash(db)).toBe(0);
    const set = await send('owner', 'PATCH', '/api/v1/settings', { trashRetentionDays: 30 });
    expect(set.status).toBe(200);
    const settings = (await (await send('owner', 'GET', '/api/v1/settings')).json()) as { data: { trashRetentionDays: number } };
    expect(settings.data.trashRetentionDays).toBe(30);

    expect(await purgeExpiredTrash(db)).toBe(1);
    expect((await send('owner', 'GET', `/api/v1/content/post/${oldTrash}`)).status).toBe(404);
    expect((await send('owner', 'GET', `/api/v1/content/post/${newTrash}`)).status).toBe(200);
    expect((await send('owner', 'GET', `/api/v1/content/post/${oldDraft}`)).status).toBe(200);
  });

  it('list contract: perPage alias works and order is case-insensitive like the shared lists (task 54)', async () => {
    const res = await send('owner', 'GET', '/api/v1/content/post?status=all&perPage=2&sort=title&order=DESC');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { items: unknown[]; pagination: { limit: number }; sort: { field: string; order: string } } };
    expect(body.data.pagination.limit).toBe(2);
    expect(body.data.items.length).toBeLessThanOrEqual(2);
    expect(body.data.sort).toEqual({ field: 'title', order: 'desc' });
    // An explicit limit still wins over the alias.
    const both = (await (await send('owner', 'GET', '/api/v1/content/post?status=all&limit=3&perPage=2')).json()) as { data: { pagination: { limit: number } } };
    expect(both.data.pagination.limit).toBe(3);
  });

  it('duplicate: a trashed item cannot be copied, and a bulk copy keeps comments closed (task 56)', async () => {
    const trashed = await create('owner', 'Copy from trash');
    await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [trashed] });
    expect((await send('owner', 'POST', `/api/v1/content/post/${trashed}/duplicate`)).status).toBe(409);

    const closed = await create('owner', 'Closed comments copy', { commentsOpen: false });
    const bulk = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'duplicate', ids: [closed] })).json()) as {
      data: { results: Array<{ ok: boolean; newId?: string }> };
    };
    expect(bulk.data.results[0]?.ok).toBe(true);
    const copies = (await (await send('owner', 'GET', '/api/v1/content/post?status=all&summary=1&search=Closed%20comments%20copy')).json()) as {
      data: { items: Array<{ id: string; commentsOpen: boolean }> };
    };
    const copy = copies.data.items.find((i) => i.id === bulk.data.results[0]?.newId);
    expect(copy?.commentsOpen).toBe(false);
  });

  it('bulk author/terms refuse trashed items per item, like the other bulk actions (task 56)', async () => {
    const termRes = await send('owner', 'POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Trashguard', slug: 'trashguard' });
    const termId = ((await termRes.json()) as { data: { term: { id: string } } }).data.term.id;
    const trashed = await create('owner', 'Guarded trash');
    await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [trashed] });
    for (const body of [
      { action: 'add-terms', ids: [trashed], termIds: [termId] },
      { action: 'author', ids: [trashed], authorId: ids.writer },
    ]) {
      const res = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', body)).json()) as {
        data: { ok: number; results: Array<{ ok: boolean; error?: string }> };
      };
      expect(res.data.ok, body.action).toBe(0);
      expect(res.data.results[0]?.error, body.action).toMatch(/trash/i);
    }
    expect(titles(await list(`termId=${termId}`))).toEqual([]);
  });

  it('a saved view with a backwards date range is refused (task 56)', async () => {
    const res = await send('owner', 'POST', '/api/v1/content-views', {
      name: 'Backwards', postType: 'post', query: { from: '2026-02-01', to: '2026-01-01' },
    });
    expect(res.status).toBe(400);
  });

  it('empty-trash reports a per-item result for everything it deletes (tasks 54/56)', async () => {
    const a = await create('owner', 'Empty trash A');
    const b = await create('owner', 'Empty trash B');
    await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [a, b] });
    const res = await send('owner', 'POST', '/api/v1/content/post/empty-trash');
    expect(res.status).toBe(200);
    const data = ((await res.json()) as {
      data: { deleted: number; skipped: number; results: Array<{ id: string; ok: boolean; error?: string }> };
    }).data;
    expect(data.deleted).toBeGreaterThanOrEqual(2);
    expect(data.results).toHaveLength(data.deleted + data.skipped);
    for (const id of [a, b]) {
      expect(data.results.find((r) => r.id === id)).toMatchObject({ id, ok: true });
      expect((await send('owner', 'GET', `/api/v1/content/post/${id}`)).status).toBe(404);
    }
  });
});
