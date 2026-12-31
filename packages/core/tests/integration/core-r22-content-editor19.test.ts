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

describe('core round 22 content/editor: bulk pending/private/parent/featured, term bulk-delete, revision delete', () => {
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
    const res = await send(who, 'POST', '/api/v1/content/post', { status: 'draft', contentBlocks: para('Body'), ...body });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string; slug: string } } }).data.post;
  };
  const getPost = async (id: string) =>
    ((await (await send('owner', 'GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: Record<string, unknown> & { terms: Array<{ id: string }> } } }).data.post;
  const bulk = async (who: string, body: Record<string, unknown>) => {
    const res = await send(who, 'POST', '/api/v1/content/post/bulk', body);
    return { status: res.status, body: (await res.json()) as { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> } } };
  };
  const mkTerm = async (name: string, parentId?: string) => {
    const res = await send('owner', 'POST', '/api/v1/taxonomies/category/terms', { name, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { term: { id: string; slug: string; parentId: string | null } } }).data.term;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r22-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'R22', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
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

  it('bulk pending submits drafts for review; bulk private needs publish rights', async () => {
    const a = await create('owner', { title: 'Pending A' });
    const b = await create('owner', { title: 'Pending B', status: 'published' });
    const res = await bulk('owner', { action: 'pending', ids: [a.id, b.id] });
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(2);
    expect((await getPost(a.id)).status).toBe('pending');
    expect((await getPost(b.id)).status).toBe('pending');

    const priv = await bulk('owner', { action: 'private', ids: [a.id] });
    expect(priv.body.data.ok).toBe(1);
    expect((await getPost(a.id)).status).toBe('private');

    // A contributor can submit their own draft but cannot make anything private.
    const mine = await create('writer', { title: 'Writer draft' });
    expect((await bulk('writer', { action: 'pending', ids: [mine.id] })).body.data.ok).toBe(1);
    const denied = await bulk('writer', { action: 'private', ids: [mine.id] });
    expect(denied.body.data.ok).toBe(0);
    expect((await getPost(mine.id)).status).toBe('pending');
  });

  it('bulk set-parent moves under a parent, clears with null, and refuses cycles', async () => {
    const parent = await create('owner', { title: 'Parent post' });
    const child = await create('owner', { title: 'Child post' });
    const other = await create('owner', { title: 'Other post' });

    const res = await bulk('owner', { action: 'set-parent', ids: [child.id, other.id], parentId: parent.id });
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(2);
    expect((await getPost(child.id)).parentId).toBe(parent.id);

    // The parent cannot move under its own child, nor under itself.
    const cycle = await bulk('owner', { action: 'set-parent', ids: [parent.id], parentId: child.id });
    expect(cycle.body.data.ok).toBe(0);
    expect((await getPost(parent.id)).parentId ?? null).toBeNull();
    const self = await bulk('owner', { action: 'set-parent', ids: [parent.id], parentId: parent.id });
    expect(self.body.data.ok).toBe(0);

    const cleared = await bulk('owner', { action: 'set-parent', ids: [child.id], parentId: null });
    expect(cleared.body.data.ok).toBe(1);
    expect((await getPost(child.id)).parentId ?? null).toBeNull();

    // Missing key and unknown parent are refused before anything changes.
    expect((await bulk('owner', { action: 'set-parent', ids: [other.id] })).status).toBe(400);
    expect((await bulk('owner', { action: 'set-parent', ids: [other.id], parentId: 'no-such-post' })).status).toBe(400);
    expect((await getPost(other.id)).parentId).toBe(parent.id);
  });

  it('bulk set-featured-image sets and clears, refusing unknown or trashed files', async () => {
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 30, g: 120, b: 200 } } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'r22-featured.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.owner }, body: form });
    expect(up.status).toBe(201);
    const media = ((await up.json()) as { data: { id: string } }).data;

    const a = await create('owner', { title: 'Featured A' });
    const b = await create('owner', { title: 'Featured B' });
    const res = await bulk('owner', { action: 'set-featured-image', ids: [a.id, b.id], featuredImageId: media.id });
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(2);
    expect((await getPost(a.id)).featuredImageId).toBe(media.id);

    expect((await bulk('owner', { action: 'set-featured-image', ids: [a.id], featuredImageId: 'no-such-media' })).status).toBe(400);
    expect((await bulk('owner', { action: 'set-featured-image', ids: [a.id] })).status).toBe(400);
    expect((await getPost(a.id)).featuredImageId).toBe(media.id);

    const cleared = await bulk('owner', { action: 'set-featured-image', ids: [a.id], featuredImageId: null });
    expect(cleared.body.data.ok).toBe(1);
    expect((await getPost(a.id)).featuredImageId ?? null).toBeNull();

    // A trashed file cannot become the featured image.
    await send('owner', 'DELETE', `/api/v1/media/${media.id}?force=1`);
    expect((await bulk('owner', { action: 'set-featured-image', ids: [b.id], featuredImageId: media.id })).status).toBe(400);
  });

  it('term bulk-delete removes selected terms, children move up, reassign moves posts', async () => {
    const parent = await mkTerm('R22 Parent');
    const child = await mkTerm('R22 Child', parent.id);
    const keep = await mkTerm('R22 Keep');
    const gone = await mkTerm('R22 Gone');
    const post = await create('owner', { title: 'Term bulk post', status: 'published', termIds: [gone.id] });

    const res = await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-delete', { ids: [parent.id, 'missing-id'] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { deleted: number; results: Array<{ id: string; ok: boolean }> } };
    expect(body.data.deleted).toBe(1);
    expect(body.data.results.find((r) => r.id === 'missing-id')?.ok).toBe(false);
    const terms = ((await (await send('owner', 'GET', '/api/v1/taxonomies/category/terms?limit=500')).json()) as { data: { items: Array<{ id: string; parentId: string | null }> } }).data.items;
    expect(terms.find((t) => t.id === parent.id)).toBeUndefined();
    expect(terms.find((t) => t.id === child.id)?.parentId ?? null).toBeNull();

    // Reassign: the post ends up on the target term, the source is gone.
    const res2 = await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-delete', { ids: [gone.id], reassignTo: keep.id });
    expect(res2.status).toBe(200);
    expect((await getPost(post.id)).terms.map((t) => t.id)).toEqual([keep.id]);

    // Reassigning into a term that is itself being deleted is refused whole.
    expect((await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-delete', { ids: [keep.id], reassignTo: keep.id })).status).toBe(422);
    expect((await send('', 'POST', '/api/v1/taxonomies/terms/bulk-delete', { ids: [keep.id] })).status).toBe(401);
  });

  it('a single revision can be deleted without touching the post or other revisions', async () => {
    const post = await create('owner', { title: 'Revision delete post', status: 'published' });
    await send('owner', 'PATCH', `/api/v1/content/post/${post.id}`, { title: 'Revision delete post v2' });
    await send('owner', 'PATCH', `/api/v1/content/post/${post.id}`, { title: 'Revision delete post v3' });
    const list = async () =>
      ((await (await send('owner', 'GET', `/api/v1/content/post/${post.id}/revisions`)).json()) as { data: { items: Array<{ id: string }> } }).data.items;
    const before = await list();
    expect(before.length).toBeGreaterThanOrEqual(2);

    const res = await send('owner', 'DELETE', `/api/v1/content/post/${post.id}/revisions/${before[0]!.id}`);
    expect(res.status).toBe(200);
    const after = await list();
    expect(after.map((r) => r.id)).not.toContain(before[0]!.id);
    expect(after.length).toBe(before.length - 1);
    expect((await getPost(post.id)).title).toBe('Revision delete post v3');

    expect((await send('owner', 'DELETE', `/api/v1/content/post/${post.id}/revisions/no-such`)).status).toBe(404);
    expect((await send('owner', 'DELETE', `/api/v1/content/post/no-such/revisions/${after[0]!.id}`)).status).toBe(404);
    expect((await send('', 'DELETE', `/api/v1/content/post/${post.id}/revisions/${after[0]!.id}`)).status).toBe(401);
  });
});
