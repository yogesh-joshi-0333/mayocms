import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('core round 20 content/editor: bulk archive, slug check, unused-term prune, media empty trash', () => {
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
    return ((await res.json()) as { data: { post: { id: string; slug: string } } }).data.post;
  };
  const getPost = async (id: string) =>
    ((await (await send('owner', 'GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: Record<string, unknown> } }).data.post;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r20-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'R20', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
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

  it('bulk archive archives live items, refuses trash per item, unarchive returns to draft', async () => {
    const a = await create('owner', { title: 'Archive A' });
    const b = await create('owner', { title: 'Archive B', status: 'draft' });
    const trashed = await create('owner', { title: 'Archive trash', status: 'trash' });

    const res = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'archive', ids: [a.id, b.id, trashed.id] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { ok: number; results: Array<{ id: string; ok: boolean }> } };
    expect(body.data.ok).toBe(2);
    expect(body.data.results.find((r) => r.id === trashed.id)?.ok).toBe(false);
    expect((await getPost(a.id)).status).toBe('archived');
    expect((await getPost(b.id)).status).toBe('archived');

    const back = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'unarchive', ids: [a.id, b.id] });
    expect(back.status).toBe(200);
    expect(((await back.json()) as typeof body).data.ok).toBe(2);
    expect((await getPost(a.id)).status).toBe('draft');
    // Unarchiving a non-archived item is refused per item, not silently drafted.
    const again = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'unarchive', ids: [a.id] })).json()) as typeof body;
    expect(again.data.ok).toBe(0);
  });

  it('slug check reports taken/free, honours excludeId, validates and gates', async () => {
    const a = await create('owner', { title: 'Slug check post' });
    const taken = await send('owner', 'GET', `/api/v1/content/post/slug-check?slug=${a.slug}`);
    expect(taken.status).toBe(200);
    expect(((await taken.json()) as { data: { available: boolean } }).data.available).toBe(false);

    const own = await send('owner', 'GET', `/api/v1/content/post/slug-check?slug=${a.slug}&excludeId=${a.id}`);
    expect(((await own.json()) as { data: { available: boolean } }).data.available).toBe(true);

    const free = await send('owner', 'GET', '/api/v1/content/post/slug-check?slug=never-used-slug-r20');
    expect(((await free.json()) as { data: { available: boolean; slug: string } }).data).toMatchObject({ available: true, slug: 'never-used-slug-r20' });

    expect((await send('owner', 'GET', '/api/v1/content/post/slug-check?slug=Bad Slug!')).status).toBe(400);
    expect((await send('owner', 'GET', '/api/v1/content/post/slug-check')).status).toBe(400);
    expect((await send('owner', 'GET', '/api/v1/content/nope-type/slug-check?slug=x')).status).toBe(404);
    expect((await send('', 'GET', '/api/v1/content/post/slug-check?slug=x')).status).toBe(401);
  });

  it('prune-unused previews, then deletes only zero-use terms and reparents children', async () => {
    const mkTerm = async (name: string, parentId?: string) => {
      const res = await send('owner', 'POST', '/api/v1/taxonomies/category/terms', { name, ...(parentId ? { parentId } : {}) });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { term: { id: string } } }).data.term.id;
    };
    const used = await mkTerm('R20 Used');
    const unusedParent = await mkTerm('R20 Unused Parent');
    const child = await mkTerm('R20 Child', unusedParent);
    const post = await create('owner', { title: 'Term prune post', termIds: [used, child] });

    const preview = await send('owner', 'POST', '/api/v1/taxonomies/category/terms/prune-unused', {});
    expect(preview.status).toBe(200);
    const pv = (await preview.json()) as { data: { applied: boolean; terms: Array<{ id: string }> } };
    expect(pv.data.applied).toBe(false);
    expect(pv.data.terms.map((t) => t.id)).toContain(unusedParent);
    expect(pv.data.terms.map((t) => t.id)).not.toContain(used);
    expect(pv.data.terms.map((t) => t.id)).not.toContain(child);

    const applied = await send('owner', 'POST', '/api/v1/taxonomies/category/terms/prune-unused', { apply: true });
    expect(applied.status).toBe(200);
    expect(((await applied.json()) as { data: { deleted: number } }).data.deleted).toBeGreaterThanOrEqual(1);

    const list = (await (await send('owner', 'GET', '/api/v1/taxonomies/category/terms?limit=500')).json()) as {
      data: { items: Array<{ id: string; parentId: string | null }> };
    };
    expect(list.data.items.some((t) => t.id === unusedParent)).toBe(false);
    expect(list.data.items.find((t) => t.id === child)?.parentId).toBeNull();
    expect(list.data.items.some((t) => t.id === used)).toBe(true);
    expect(post.id).toBeTruthy();

    expect((await send('owner', 'POST', '/api/v1/taxonomies/nope/terms/prune-unused', {})).status).toBe(404);
    expect((await send('writer', 'POST', '/api/v1/taxonomies/category/terms/prune-unused', { apply: true })).status).toBe(403);
  });

  it('media empty-trash purges trashed files only and reports kept in-use files', async () => {
    const upload = async (name: string, r: number) => {
      const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g: 40, b: 90 } } }).png().toBuffer();
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), name);
      const res = await fetch(`${baseUrl}/api/v1/media/upload`, {
        method: 'POST',
        headers: { Origin: baseUrl, Cookie: cookies.owner! },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { id: string } }).data.id;
    };
    const live = await upload('r20-live.png', 10);
    const gone = await upload('r20-gone.png', 200);
    expect((await send('owner', 'DELETE', `/api/v1/media/${gone}`)).status).toBe(200);

    const res = await send('owner', 'POST', '/api/v1/media/empty-trash', {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { deleted: number; kept: number; results: Array<{ id: string; deleted: boolean }> } };
    expect(body.data.results.find((r) => r.id === gone)?.deleted).toBe(true);
    expect(body.data.deleted).toBeGreaterThanOrEqual(1);

    const trashList = (await (await send('owner', 'GET', '/api/v1/media?trashed=1&limit=100')).json()) as { data: { items: Array<{ id: string }> } };
    expect(trashList.data.items.some((r) => r.id === gone)).toBe(false);
    const liveList = (await (await send('owner', 'GET', '/api/v1/media?limit=100')).json()) as typeof trashList;
    expect(liveList.data.items.some((r) => r.id === live)).toBe(true);

    expect((await send('writer', 'POST', '/api/v1/media/empty-trash', {})).status).toBe(403);
  });
});
