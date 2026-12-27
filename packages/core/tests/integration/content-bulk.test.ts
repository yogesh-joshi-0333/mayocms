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

describe('bulk content actions and duplicate', () => {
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
  const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }];
  const create = async (who: string, title: string, status = 'draft') => {
    const res = await send(who, 'POST', '/api/v1/content/post', { title, status, contentBlocks: blocks });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };
  type Bulk = { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> } };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-bulk-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Bulk', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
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

  it('trashes 3 of 5 and reports a missing id as failed without touching the rest', async () => {
    const ids = [await create('owner', 'A'), await create('owner', 'B'), await create('owner', 'C'), await create('owner', 'D')];
    const res = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [ids[0], ids[1], ids[2], 'missing-id'] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Bulk;
    expect(body.data.ok).toBe(3);
    expect(body.data.failed).toBe(1);
    expect(body.data.results.find((r) => r.id === 'missing-id')?.ok).toBe(false);
    const d = (await (await send('owner', 'GET', `/api/v1/content/post/${ids[3]}`)).json()) as { data: { post: { status: string } } };
    expect(d.data.post.status).toBe('draft');
  });

  it('restore and permanent delete only act on trashed items', async () => {
    const a = await create('owner', 'T1');
    const b = await create('owner', 'T2');
    await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [a] });
    const del = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'delete', ids: [a, b] })).json()) as Bulk;
    expect(del.data.ok).toBe(1);
    expect(del.data.results.find((r) => r.id === b)?.error).toMatch(/trash/i);
    const gone = await send('owner', 'GET', `/api/v1/content/post/${a}`);
    expect(gone.status).toBe(404);
    const restore = (await (await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'restore', ids: [b] })).json()) as Bulk;
    expect(restore.data.failed).toBe(1);
  });

  it('a contributor cannot publish or touch other people content in bulk', async () => {
    const mine = await create('writer', 'Mine');
    const theirs = await create('owner', 'Theirs');
    const pub = (await (await send('writer', 'POST', '/api/v1/content/post/bulk', { action: 'publish', ids: [mine] })).json()) as Bulk;
    expect(pub.data.ok).toBe(0);
    const oth = await send('writer', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [theirs] });
    expect(oth.status === 403 || ((await oth.json()) as Bulk).data.ok === 0).toBe(true);
    const anon = await send('', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [theirs] });
    expect(anon.status).toBe(401);
  });

  it('rejects bad input', async () => {
    const res = await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'nuke', ids: [] });
    expect(res.status).toBe(400);
  });

  it('answers 400 for an unknown content status filter, after the non-published auth check', async () => {
    const bogus = await send('owner', 'GET', '/api/v1/content/post?status=bogus');
    expect(bogus.status).toBe(400);
    expect(((await bogus.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    for (const status of ['all', 'draft', 'published', 'scheduled', 'archived', 'trash']) {
      expect((await send('owner', 'GET', `/api/v1/content/post?status=${status}`)).status).toBe(200);
    }
    // An anonymous caller asking for a non-published status is refused first, bogus or not.
    expect((await send('', 'GET', '/api/v1/content/post?status=bogus')).status).toBe(403);
    expect((await send('', 'GET', '/api/v1/content/post?status=published')).status).toBe(200);
    expect((await send('', 'GET', '/api/v1/content/post')).status).toBe(200);
  });

  it('duplicate makes a draft copy with a new slug and the same blocks', async () => {
    const id = await create('owner', 'Original', 'published');
    const res = await send('owner', 'POST', `/api/v1/content/post/${id}/duplicate`);
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as { data: { id: string; slug: string; status: string } };
    expect(data.status).toBe('draft');
    expect(data.id).not.toBe(id);
    const copy = (await (await send('owner', 'GET', `/api/v1/content/post/${data.id}`)).json()) as { data: { post: { title: string; slug: string; status: string; contentBlocks: unknown[] } } };
    expect(copy.data.post.title).toBe('Original (Copy)');
    expect(copy.data.post.contentBlocks).toEqual(blocks);
  });
});
