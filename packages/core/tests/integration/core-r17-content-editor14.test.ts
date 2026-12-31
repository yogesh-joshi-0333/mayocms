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
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// R17 content/editor14: per-post comments open/closed, bulk stick/unstick,
// moderator comment counts, single media read.
describe('core r17 content/editor14', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as { data: Record<string, never> & { post: { id: string; commentsOpen?: boolean; isSticky?: boolean }; ok: number; failed: number; results: Array<{ error?: string }>; all: number; pending: number; approved: number; spam: number; trash: number; id: string; originalName: string; deletedAt: string | null }; error: { code: string } } };
  };
  const createPost = async (body: Record<string, unknown>) => {
    const res = await call('POST', '/api/v1/content/post', body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.data.post as { id: string; commentsOpen?: boolean };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-r17-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R17', adminUsername: 'owner', adminEmail: 'owner@r17.test', adminPassword: 'Password123' }, false);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'owner@r17.test', password: 'Password123' }) });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toBeTruthy();
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('per-post commentsOpen: closed post refuses visitor comments, reopening allows them', async () => {
    const closed = await createPost({ title: 'Closed', slug: 'closed', status: 'published', commentsOpen: false });
    expect(closed.commentsOpen).toBe(false);
    const got = await call('GET', `/api/v1/content/post/${closed.id}`, undefined, false);
    expect(got.json.data.post.commentsOpen).toBe(false);

    const refused = await call('POST', '/api/v1/comments', { postId: closed.id, authorName: 'V', authorEmail: 'v@example.com', content: 'Hello there' }, false);
    expect(refused.status).toBe(403);
    expect(refused.json.error.code).toBe('COMMENTS_CLOSED');

    const open = await createPost({ title: 'Open', slug: 'open-r17', status: 'published' });
    expect(open.commentsOpen).toBe(true);
    expect((await call('POST', '/api/v1/comments', { postId: open.id, authorName: 'V', authorEmail: 'v@example.com', content: 'Hello there' }, false)).status).toBe(201);

    const patched = await call('PATCH', `/api/v1/content/post/${closed.id}`, { commentsOpen: true });
    expect(patched.status, JSON.stringify(patched.json)).toBe(200);
    expect((await call('GET', `/api/v1/content/post/${closed.id}`)).json.data.post.commentsOpen).toBe(true);
    expect((await call('POST', '/api/v1/comments', { postId: closed.id, authorName: 'V', authorEmail: 'v@example.com', content: 'Now allowed' }, false)).status).toBe(201);
  });

  it('bulk stick/unstick flips isSticky and refuses trashed posts per item', async () => {
    const a = await createPost({ title: 'Stick A', slug: 'stick-a', status: 'published' });
    const b = await createPost({ title: 'Stick B', slug: 'stick-b', status: 'published' });
    const stick = await call('POST', '/api/v1/content/post/bulk', { action: 'stick', ids: [a.id, b.id, 'missing-id'] });
    expect(stick.status, JSON.stringify(stick.json)).toBe(200);
    expect(stick.json.data.ok).toBe(2);
    expect(stick.json.data.failed).toBe(1);
    expect((await call('GET', `/api/v1/content/post/${a.id}`)).json.data.post.isSticky).toBe(true);

    const unstick = await call('POST', '/api/v1/content/post/bulk', { action: 'unstick', ids: [a.id] });
    expect(unstick.json.data.ok).toBe(1);
    expect((await call('GET', `/api/v1/content/post/${a.id}`)).json.data.post.isSticky).toBe(false);
    expect((await call('GET', `/api/v1/content/post/${b.id}`)).json.data.post.isSticky).toBe(true);

    await call('POST', '/api/v1/content/post/bulk', { action: 'trash', ids: [b.id] });
    const trashed = await call('POST', '/api/v1/content/post/bulk', { action: 'unstick', ids: [b.id] });
    expect(trashed.json.data.ok).toBe(0);
    expect(trashed.json.data.results[0].error).toMatch(/trash/i);
  });

  it('comment counts by status for moderators only', async () => {
    const counts = await call('GET', '/api/v1/comments/counts');
    expect(counts.status, JSON.stringify(counts.json)).toBe(200);
    const d = counts.json.data;
    expect(d.all).toBe(d.pending + d.approved + d.spam + d.trash);
    expect(d.pending).toBeGreaterThanOrEqual(2);
    expect((await call('GET', '/api/v1/comments/counts', undefined, false)).status).toBe(401);
  });

  it('single media read returns the asset; unknown id 404; anonymous refused', async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'r17.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status).toBe(201);
    const asset = ((await up.json()) as { data: { id: string } }).data;
    const got = await call('GET', `/api/v1/media/${asset.id}`);
    expect(got.status, JSON.stringify(got.json)).toBe(200);
    expect(got.json.data.id).toBe(asset.id);
    expect(got.json.data.originalName).toBe('r17.png');
    expect((await call('GET', '/api/v1/media/no-such-id')).status).toBe(404);
    expect((await call('GET', `/api/v1/media/${asset.id}`, undefined, false)).status).toBe(401);
    // Trashed asset: hidden unless caller may delete (owner can), like the trash list.
    await call('DELETE', `/api/v1/media/${asset.id}`);
    const trashed = await call('GET', `/api/v1/media/${asset.id}`);
    expect(trashed.status).toBe(200);
    expect(trashed.json.data.deletedAt).toBeTruthy();
  });
});
