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

describe('core round 21 content/editor: bulk set-terms, bulk duplicate, media bulk metadata, term duplicate', () => {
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
    ((await (await send('owner', 'GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: Record<string, unknown> & { terms: Array<{ id: string }> } } }).data.post;
  const mkTerm = async (name: string, parentId?: string) => {
    const res = await send('owner', 'POST', '/api/v1/taxonomies/category/terms', { name, description: `${name} desc`, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { term: { id: string; slug: string } } }).data.term;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r21-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'R21', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
    await login('owner');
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

  it('bulk set-terms replaces exactly and empty list clears', async () => {
    const a = await mkTerm('R21 Alpha');
    const b = await mkTerm('R21 Beta');
    const c = await mkTerm('R21 Gamma');
    const post = await create('owner', { title: 'Set terms post', termIds: [a.id, b.id] });
    const other = await create('owner', { title: 'Set terms other', termIds: [a.id] });

    const res = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'set-terms', ids: [post.id, other.id], termIds: [c.id] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { ok: number } }).data.ok).toBe(2);
    expect((await getPost(post.id)).terms.map((t) => t.id)).toEqual([c.id]);
    expect((await getPost(other.id)).terms.map((t) => t.id)).toEqual([c.id]);

    const cleared = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'set-terms', ids: [post.id], termIds: [] });
    expect(cleared.status).toBe(200);
    expect((await getPost(post.id)).terms).toEqual([]);

    // Missing termIds and unknown term are refused before anything changes.
    expect((await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'set-terms', ids: [other.id] })).status).toBe(400);
    expect((await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'set-terms', ids: [other.id], termIds: ['no-such-term'] })).status).toBe(400);
    expect((await getPost(other.id)).terms.map((t) => t.id)).toEqual([c.id]);
  });

  it('bulk duplicate makes draft copies and reports new ids per item', async () => {
    const term = await mkTerm('R21 Dup Term');
    const a = await create('owner', { title: 'Dup A', termIds: [term.id] });
    const b = await create('owner', { title: 'Dup B', status: 'draft' });
    const res = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'duplicate', ids: [a.id, b.id, 'missing-id'] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; newId?: string }> } };
    expect(body.data.ok).toBe(2);
    expect(body.data.failed).toBe(1);
    const copyA = body.data.results.find((r) => r.id === a.id);
    expect(copyA?.newId).toBeTruthy();
    const copy = await getPost(copyA!.newId!);
    expect(copy.status).toBe('draft');
    expect(copy.title).toBe('Dup A (Copy)');
    expect(copy.terms.map((t) => t.id)).toEqual([term.id]);
    expect((await getPost(a.id)).status).toBe('published');
  });

  it('media bulk-metadata sets caption/title/description on selected files only', async () => {
    const upload = async (r: number, name: string) => {
      const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g: 40, b: 90 } } }).png().toBuffer();
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), name);
      const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.owner }, body: form });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { id: string } }).data;
    };
    const one = await upload(200, 'bulk-meta-one.png');
    const two = await upload(120, 'bulk-meta-two.png');
    const res = await send('owner', 'POST', '/api/v1/media/bulk-metadata', {
      ids: [one.id, two.id, 'missing-id'],
      caption: 'Shared caption',
      title: 'Shared title',
      description: 'Shared description',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { updated: number; results: Array<{ id: string; ok: boolean }> } };
    expect(body.data.updated).toBe(2);
    expect(body.data.results.find((r) => r.id === 'missing-id')?.ok).toBe(false);

    const list = (await (await send('owner', 'GET', '/api/v1/media?limit=100')).json()) as { data: { items: Array<Record<string, unknown>> } };
    const item = list.data.items.find((i) => i.id === one.id);
    expect(item).toMatchObject({ caption: 'Shared caption', title: 'Shared title', description: 'Shared description' });

    // No field at all is a validation error, not a silent no-op.
    expect((await send('owner', 'POST', '/api/v1/media/bulk-metadata', { ids: [one.id] })).status).toBe(400);
    expect((await send('', 'POST', '/api/v1/media/bulk-metadata', { ids: [one.id], caption: 'x' })).status).toBe(401);
  });

  it('term duplicate copies name/description/parent with a fresh slug, no assignments', async () => {
    const parent = await mkTerm('R21 Parent');
    const src = await mkTerm('R21 Source', parent.id);
    const post = await create('owner', { title: 'Term dup post', termIds: [src.id] });

    const res = await send('owner', 'POST', `/api/v1/taxonomies/terms/${src.id}/duplicate`, {});
    expect(res.status).toBe(201);
    const copy = ((await res.json()) as { data: { term: { id: string; name: string; slug: string; description: string; parentId: string } } }).data.term;
    expect(copy.id).not.toBe(src.id);
    expect(copy.name).toBe('R21 Source (Copy)');
    expect(copy.slug).toBe(`${src.slug}-copy`);
    expect(copy.description).toBe('R21 Source desc');
    expect(copy.parentId).toBe(parent.id);
    expect((await getPost(post.id)).terms.map((t) => t.id)).toEqual([src.id]);

    const again = await send('owner', 'POST', `/api/v1/taxonomies/terms/${src.id}/duplicate`, {});
    expect(again.status).toBe(201);
    expect(((await again.json()) as { data: { term: { slug: string } } }).data.term.slug).toBe(`${src.slug}-copy-2`);

    expect((await send('owner', 'POST', '/api/v1/taxonomies/terms/no-such/duplicate', {})).status).toBe(404);
    expect((await send('', 'POST', `/api/v1/taxonomies/terms/${src.id}/duplicate`, {})).status).toBe(401);
  });
});
