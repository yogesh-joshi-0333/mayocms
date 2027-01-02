import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { comments } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Task 54 server side: users list role filter, comments bulk with per-item results.
describe('admin list contract server side (task 54)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-list-contract-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'L', adminUsername: 'owner', adminEmail: 'owner@l.test', adminPassword: 'SuperSecret123!' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'owner', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    for (const [username, roleId] of [['eddie', 'editor'], ['anna', 'author'], ['anne', 'author']] as const) {
      const res = await send('POST', '/api/v1/users', { username, email: `${username}@l.test`, displayName: username, password: 'SuperSecret123!', roleId });
      expect(res.status).toBe(201);
    }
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

  it('filters users by role and refuses an unknown role', async () => {
    const authors = (await (await send('GET', '/api/v1/users?roleId=author')).json()) as { data: { items: Array<{ username: string }>; total: number } };
    expect(authors.data.total).toBe(2);
    expect(authors.data.items.map((u) => u.username).sort()).toEqual(['anna', 'anne']);
    const editors = (await (await send('GET', '/api/v1/users?roleId=editor&search=eddie')).json()) as { data: { total: number } };
    expect(editors.data.total).toBe(1);
    expect((await send('GET', '/api/v1/users?roleId=no-such-role')).status).toBe(400);
  });

  it('bulk-moderates comments per item: one missing id never blocks the rest', async () => {
    const postRes = await send('POST', '/api/v1/content/post', {
      title: 'Commented', status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }],
    });
    expect(postRes.status).toBe(201);
    const postId = ((await postRes.json()) as { data: { post: { id: string } } }).data.post.id;
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const now = new Date().toISOString();
    for (const id of ['c-one', 'c-two', 'c-three']) {
      await execRun(db.insert(comments).values({
        id, postId, authorName: id, authorEmail: `${id}@l.test`, content: `hi ${id}`,
        status: 'pending', createdAt: now,
      }));
    }
    const res = await send('POST', '/api/v1/comments/bulk', { action: 'approved', ids: ['c-one', 'c-two', 'c-missing'] });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> } };
    expect(json.data.ok).toBe(2);
    expect(json.data.failed).toBe(1);
    expect(json.data.results.find((r) => r.id === 'c-missing')).toEqual({ id: 'c-missing', ok: false, error: 'Comment not found.' });

    const approved = (await (await send('GET', '/api/v1/comments?status=approved')).json()) as { data: { total: number } };
    expect(approved.data.total).toBe(2);
    const pending = (await (await send('GET', '/api/v1/comments?status=pending')).json()) as { data: { total: number } };
    expect(pending.data.total).toBe(1);

    // Both directions, ties broken by id.
    const order = async (q: string) =>
      ((await (await send('GET', `/api/v1/comments?status=all${q}`)).json()) as { data: { items: Array<{ id: string }> } }).data.items.map((i) => i.id);
    expect(await order('')).toEqual(['c-two', 'c-three', 'c-one']);
    expect(await order('&sort=oldest')).toEqual(['c-one', 'c-three', 'c-two']);
    expect(await order('&sort=newest')).toEqual(['c-two', 'c-three', 'c-one']);

    // Shared list contract: a typo or an unsupported list option is a 422 with details,
    // never a silent newest-first answer that looks right.
    for (const [q, path] of [
      ['&sort=olderst', 'sort'],
      ['&sort=oldest&sort=newest', 'sort'],
      ['&sort=-oldest', 'sort'],
      ['&order=asc', 'sort'],
      ['&fields=id', 'fields'],
      ['&sort=oldest&cursor=abc', 'sort'],
    ] as const) {
      const bad = await send('GET', `/api/v1/comments?status=all${q}`);
      expect(bad.status, q).toBe(422);
      const body = (await bad.json()) as { error: { code: string; details: Array<{ path: string }> } };
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.details.map((d) => d.path)).toContain(path);
    }

    // Invalid bulk requests are refused whole, before anything changes.
    expect((await send('POST', '/api/v1/comments/bulk', { action: 'explode', ids: ['c-three'] })).status).toBe(400);
    expect((await send('POST', '/api/v1/comments/bulk', { action: 'spam', ids: [] })).status).toBe(400);
    const stillPending = (await (await send('GET', '/api/v1/comments?status=pending')).json()) as { data: { total: number } };
    expect(stillPending.data.total).toBe(1);
  });

  it('terms list refuses order= or +/- on sort=newest/oldest instead of silently answering newest first', async () => {
    for (const name of ['t-one', 't-two']) {
      expect((await send('POST', '/api/v1/taxonomies/category/terms', { name, slug: name })).status).toBe(201);
    }
    const ok = await send('GET', '/api/v1/taxonomies/category/terms?sort=oldest');
    expect(ok.status).toBe(200);
    for (const q of ['sort=newest&order=asc', 'sort=oldest&order=desc', 'sort=-oldest', 'sort=%2Bnewest']) {
      const res = await send('GET', `/api/v1/taxonomies/category/terms?${q}`);
      expect(res.status, q).toBe(422);
      const body = (await res.json()) as { error: { code: string; details: Array<{ path: string }> } };
      expect(body.error.code, q).toBe('VALIDATION_ERROR');
      expect(body.error.details[0]?.path, q).toBe('sort');
    }
    // Other sorts keep order=.
    const byName = (await (await send('GET', '/api/v1/taxonomies/category/terms?sort=name&order=desc')).json()) as { data: { items: Array<{ slug: string }> } };
    const slugs = byName.data.items.map((t) => t.slug).filter((s) => s.startsWith('t-'));
    expect(slugs).toEqual(['t-two', 't-one']);
  });
});
