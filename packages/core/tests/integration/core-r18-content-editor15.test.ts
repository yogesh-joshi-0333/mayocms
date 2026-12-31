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

describe('content counts, empty trash and comment empty (R18)', () => {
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

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r18-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'R18', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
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

  it('counts by status, scoped for a contributor, refused anonymously', async () => {
    await create('owner', 'Pub', 'published');
    await create('owner', 'OwnerDraft');
    const mine = await create('writer', 'WriterDraft');
    await send('owner', 'POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [await create('owner', 'Trashed')] });
    expect(mine).toBeTruthy();

    const res = await send('owner', 'GET', '/api/v1/content/post/counts');
    expect(res.status).toBe(200);
    const counts = ((await res.json()) as { data: Record<string, number> }).data;
    expect(counts.published).toBeGreaterThanOrEqual(1);
    expect(counts.draft).toBeGreaterThanOrEqual(2);
    expect(counts.trash).toBe(1);
    expect(counts.all).toBe(counts.published + counts.draft + counts.pending + counts.private + counts.scheduled + counts.archived + counts.trash);

    // Contributor: published counts everyone, other statuses only their own.
    const w = ((await (await send('writer', 'GET', '/api/v1/content/post/counts')).json()) as { data: Record<string, number> }).data;
    expect(w.published).toBe(counts.published);
    expect(w.draft).toBe(1);
    expect(w.trash).toBe(0);

    expect((await send('', 'GET', '/api/v1/content/post/counts')).status).toBe(401);
    expect((await send('owner', 'GET', '/api/v1/content/nope/counts')).status).toBe(404);
  });

  it('empty-trash permanently deletes only trashed items of that type', async () => {
    const keep = await create('owner', 'KeepDraft');
    const before = ((await (await send('owner', 'GET', '/api/v1/content/post/counts')).json()) as { data: Record<string, number> }).data;
    expect(before.trash).toBeGreaterThanOrEqual(1);

    expect((await send('', 'POST', '/api/v1/content/post/empty-trash')).status).toBe(401);
    expect((await send('writer', 'POST', '/api/v1/content/post/empty-trash')).status).toBe(403);

    const res = await send('owner', 'POST', '/api/v1/content/post/empty-trash');
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: { deleted: number } }).data;
    expect(data.deleted).toBe(before.trash);

    const after = ((await (await send('owner', 'GET', '/api/v1/content/post/counts')).json()) as { data: Record<string, number> }).data;
    expect(after.trash).toBe(0);
    expect((await send('owner', 'GET', `/api/v1/content/post/${keep}`)).status).toBe(200);
    // Second call is a clean no-op.
    const again = ((await (await send('owner', 'POST', '/api/v1/content/post/empty-trash')).json()) as { data: { deleted: number } }).data;
    expect(again.deleted).toBe(0);
  });

  it('comment empty deletes only the named spam/trash bucket', async () => {
    const postId = await create('owner', 'Commented', 'published');
    const mk = async (text: string) => {
      const r = await send('', 'POST', '/api/v1/comments', { postId, authorName: 'V', authorEmail: 'v@h.test', content: text });
      expect([200, 201]).toContain(r.status);
    };
    await mk('first comment here');
    await mk('second comment here');
    const list = ((await (await send('owner', 'GET', '/api/v1/comments?status=all&perPage=50')).json()) as { data: { items: Array<{ id: string; content: string }> } }).data.items;
    const first = list.find((c) => c.content.includes('first'))!;
    const second = list.find((c) => c.content.includes('second'))!;
    await send('owner', 'PATCH', `/api/v1/comments/${first.id}`, { status: 'spam' });
    await send('owner', 'PATCH', `/api/v1/comments/${second.id}`, { status: 'approved' });

    expect((await send('owner', 'POST', '/api/v1/comments/empty', { status: 'approved' })).status).toBe(400);
    expect((await send('', 'POST', '/api/v1/comments/empty', { status: 'spam' })).status).toBe(401);

    const res = await send('owner', 'POST', '/api/v1/comments/empty', { status: 'spam' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { deleted: number; status: string } }).data).toMatchObject({ deleted: 1, status: 'spam' });

    const left = ((await (await send('owner', 'GET', '/api/v1/comments?status=all&perPage=50')).json()) as { data: { items: Array<{ id: string }> } }).data.items;
    expect(left.some((c) => c.id === first.id)).toBe(false);
    expect(left.some((c) => c.id === second.id)).toBe(true);
  });
});
