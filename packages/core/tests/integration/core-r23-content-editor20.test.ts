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

describe('core round 23 content/editor: bulk schedule/locale/embeds, term bulk-set-parent, folder bulk-delete', () => {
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
    ((await (await send('owner', 'GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: Record<string, unknown> } }).data.post;
  const bulk = async (who: string, body: Record<string, unknown>) => {
    const res = await send(who, 'POST', '/api/v1/content/post/bulk', body);
    return { status: res.status, body: (await res.json()) as { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> } } };
  };
  const mkTerm = async (name: string, parentId?: string) => {
    const res = await send('owner', 'POST', '/api/v1/taxonomies/category/terms', { name, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { term: { id: string; parentId: string | null } } }).data.term;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r23-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'R23', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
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

  it('bulk schedule sets a future publish time; past/missing dates and contributors are refused', async () => {
    const a = await create('owner', { title: 'Schedule A' });
    const b = await create('owner', { title: 'Schedule B', status: 'published' });
    const when = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const res = await bulk('owner', { action: 'schedule', ids: [a.id, b.id], publishedAt: when });
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(2);
    expect((await getPost(a.id)).status).toBe('scheduled');
    expect((await getPost(a.id)).publishedAt).toBe(when);
    expect((await getPost(b.id)).status).toBe('scheduled');

    expect((await bulk('owner', { action: 'schedule', ids: [a.id] })).status).toBe(400);
    expect((await bulk('owner', { action: 'schedule', ids: [a.id], publishedAt: 'not-a-date' })).status).toBe(400);
    const past = await bulk('owner', { action: 'schedule', ids: [a.id], publishedAt: '2020-01-01T00:00:00.000Z' });
    expect(past.status).toBe(400);
    expect((await getPost(a.id)).publishedAt).toBe(when);

    const mine = await create('writer', { title: 'Writer schedule' });
    const denied = await bulk('writer', { action: 'schedule', ids: [mine.id], publishedAt: when });
    expect(denied.body.data.ok).toBe(0);
    expect((await getPost(mine.id)).status).toBe('draft');
  });

  it('bulk set-locale changes language, refusing bad codes and trashed items', async () => {
    const a = await create('owner', { title: 'Locale A' });
    const b = await create('owner', { title: 'Locale B' });
    const res = await bulk('owner', { action: 'set-locale', ids: [a.id, b.id], locale: 'gu' });
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(2);
    expect((await getPost(a.id)).locale).toBe('gu');

    expect((await bulk('owner', { action: 'set-locale', ids: [a.id], locale: 'not a locale!' })).status).toBe(400);
    expect((await bulk('owner', { action: 'set-locale', ids: [a.id] })).status).toBe(400);
    expect((await getPost(a.id)).locale).toBe('gu');

    await bulk('owner', { action: 'trash', ids: [b.id] });
    const trashed = await bulk('owner', { action: 'set-locale', ids: [b.id], locale: 'hi' });
    expect(trashed.body.data.ok).toBe(0);
  });

  it('bulk embeds sets the click-to-load override and clears it with null', async () => {
    const a = await create('owner', { title: 'Embeds A' });
    const res = await bulk('owner', { action: 'embeds', ids: [a.id], embedsClickToLoad: true });
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(1);
    expect((await getPost(a.id)).embedsClickToLoad).toBe(true);

    expect((await bulk('owner', { action: 'embeds', ids: [a.id] })).status).toBe(400);
    expect((await getPost(a.id)).embedsClickToLoad).toBe(true);

    const cleared = await bulk('owner', { action: 'embeds', ids: [a.id], embedsClickToLoad: null });
    expect(cleared.body.data.ok).toBe(1);
    expect((await getPost(a.id)).embedsClickToLoad ?? null).toBeNull();
  });

  it('term bulk-set-parent moves terms, clears with null, and refuses cycles', async () => {
    const parent = await mkTerm('R23 Parent');
    const child = await mkTerm('R23 Child');
    const other = await mkTerm('R23 Other');

    const res = await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-set-parent', { ids: [child.id, other.id, 'missing-id'], parentId: parent.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { updated: number; results: Array<{ id: string; ok: boolean }> } };
    expect(body.data.updated).toBe(2);
    expect(body.data.results.find((r) => r.id === 'missing-id')?.ok).toBe(false);
    const terms = async () =>
      ((await (await send('owner', 'GET', '/api/v1/taxonomies/category/terms?limit=500')).json()) as { data: { items: Array<{ id: string; parentId: string | null }> } }).data.items;
    expect((await terms()).find((t) => t.id === child.id)?.parentId).toBe(parent.id);

    // The parent cannot move under its own child, nor under itself.
    const cycle = await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-set-parent', { ids: [parent.id], parentId: child.id });
    expect(((await cycle.json()) as { data: { updated: number } }).data.updated).toBe(0);
    const self = await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-set-parent', { ids: [parent.id], parentId: parent.id });
    expect(((await self.json()) as { data: { updated: number } }).data.updated).toBe(0);

    const cleared = await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-set-parent', { ids: [child.id], parentId: null });
    expect(((await cleared.json()) as { data: { updated: number } }).data.updated).toBe(1);
    expect((await terms()).find((t) => t.id === child.id)?.parentId ?? null).toBeNull();

    expect((await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-set-parent', { ids: [other.id] })).status).toBe(400);
    expect((await send('owner', 'POST', '/api/v1/taxonomies/terms/bulk-set-parent', { ids: [other.id], parentId: 'no-such-term' })).status).toBe(400);
    expect((await send('', 'POST', '/api/v1/taxonomies/terms/bulk-set-parent', { ids: [other.id], parentId: null })).status).toBe(401);
  });

  it('media folder bulk-delete removes folders, files and subfolders move up', async () => {
    const mkFolder = async (name: string, parentId?: string) => {
      const res = await send('owner', 'POST', '/api/v1/media/folders', { name, ...(parentId ? { parentId } : {}) });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { folder: { id: string; parentId: string | null } } }).data.folder;
    };
    const top = await mkFolder('R23 Top');
    const mid = await mkFolder('R23 Mid', top.id);
    const leaf = await mkFolder('R23 Leaf', mid.id);
    const other = await mkFolder('R23 Other');

    const res = await send('owner', 'POST', '/api/v1/media/folders/bulk-delete', { ids: [mid.id, other.id, 'missing-id'] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { deleted: number; results: Array<{ id: string; ok: boolean }> } };
    expect(body.data.deleted).toBe(2);
    expect(body.data.results.find((r) => r.id === 'missing-id')?.ok).toBe(false);

    const folders = ((await (await send('owner', 'GET', '/api/v1/media/folders')).json()) as { data: { folders: Array<{ id: string; parentId: string | null }> } }).data.folders;
    expect(folders.find((f) => f.id === mid.id)).toBeUndefined();
    expect(folders.find((f) => f.id === other.id)).toBeUndefined();
    expect(folders.find((f) => f.id === leaf.id)?.parentId).toBe(top.id);

    expect((await send('', 'POST', '/api/v1/media/folders/bulk-delete', { ids: [top.id] })).status).toBe(401);
  });
});
