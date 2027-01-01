import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { expireDuePosts, getPostExpiry, getScheduleFailure, publishDueScheduledPosts, setPostExpiry } from '../../src/server/services/content/scheduler.js';
import { createPreviewToken, revokePreviewLinks, verifyPreviewToken } from '../../src/server/services/content/preview-service.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

describe('scheduling reliability and revocable previews', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const db = () => getDatabase(process.env.DATABASE_PATH).db;
  let cookie = '';

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-schedrel-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Jobs',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
      }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const create = async (slug: string, at: string, status = 'scheduled') => {
    const res = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: JSON.stringify({ title: slug, slug, status, publishedAt: at }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };
  const statusOf = async (id: string) => {
    const res = await fetch(`${baseUrl}/api/v1/content/post/${id}`, { headers: { Cookie: cookie } });
    return ((await res.json()) as { data: { post: { status: string } } }).data.post.status;
  };

  it('catches up due posts oldest first, in batches', async () => {
    const base = Date.now() + 3_600_000;
    const ids = [
      await create('late-c', new Date(base + 3000).toISOString()),
      await create('late-a', new Date(base + 1000).toISOString()),
      await create('late-b', new Date(base + 2000).toISOString()),
    ];
    const order: string[] = [];
    pluginEngine.hooks.on<{ postId: string; newStatus: string; source?: string }>('transition_post_status', (p) => {
      // Create requests may still be emitting their own transition; only count the scheduler's.
      if (p.source === 'scheduler') order.push(p.postId);
    }, 10, 'order-test');
    expect(await publishDueScheduledPosts(db(), new Date(base + 10_000).toISOString())).toBe(3);
    expect(order).toEqual([ids[1], ids[2], ids[0]]);
  });

  it('keeps a post scheduled with a visible error when publishing fails, then backs off', async () => {
    const at = new Date(Date.now() + 7_200_000).toISOString();
    const id = await create('flaky', at);
    const spy = vi.spyOn(pluginEngine.hooks, 'emit').mockRejectedValue(new Error('hook exploded'));
    const t0 = new Date(Date.now() + 8_000_000);
    expect(await publishDueScheduledPosts(db(), t0.toISOString())).toBe(0);
    expect(await statusOf(id)).toBe('scheduled');
    const f1 = await getScheduleFailure(db(), id);
    expect(f1).toMatchObject({ attempts: 1, error: 'hook exploded', needsAttention: false });
    // Inside the backoff window nothing is tried.
    spy.mockClear();
    expect(await publishDueScheduledPosts(db(), new Date(t0.getTime() + 30_000).toISOString())).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    // After 1, 5, 15 minutes it is tried again; the fourth failure needs attention.
    let t = t0.getTime();
    for (const wait of [61_000, 301_000, 901_000]) {
      t += wait;
      await publishDueScheduledPosts(db(), new Date(t).toISOString());
    }
    const f4 = await getScheduleFailure(db(), id);
    expect(f4).toMatchObject({ attempts: 4, needsAttention: true });
    spy.mockRestore();
    // A post that needs attention is left alone until someone retries it.
    expect(await publishDueScheduledPosts(db(), new Date(t + 3_600_000).toISOString())).toBe(0);
    const retry = await fetch(`${baseUrl}/api/v1/content/post/${id}/schedule-retry`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
    });
    expect(retry.status).toBe(200);
    expect(await publishDueScheduledPosts(db(), new Date(t + 3_600_000).toISOString())).toBe(1);
    expect(await statusOf(id)).toBe('published');
    expect(await getScheduleFailure(db(), id)).toBeNull();
  });

  it('revoked preview links answer 410 and new links work; editors can preview by session', async () => {
    const id = await create('preview-me', new Date().toISOString(), 'draft');
    const link = async () => {
      const res = await fetch(`${baseUrl}/api/v1/content/post/${id}/preview-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
        body: JSON.stringify({ ttlHours: 24 }),
      });
      return ((await res.json()) as { data: { url: string; expiresInSeconds: number } }).data;
    };
    const first = await link();
    expect(first.expiresInSeconds).toBe(86_400);
    expect((await fetch(`${baseUrl}${first.url}`)).status).toBe(200);
    const del = await fetch(`${baseUrl}/api/v1/content/post/${id}/preview-link`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Cookie: cookie },
    });
    expect(del.status).toBe(200);
    const gone = await fetch(`${baseUrl}${first.url}`);
    expect(gone.status).toBe(410);
    expect(gone.headers.get('x-robots-tag')).toContain('noindex');
    expect(gone.headers.get('cache-control')).toContain('no-store');
    expect((await fetch(`${baseUrl}${(await link()).url}`)).status).toBe(200);
    // Signed-in editor: no token needed; anonymous visitor gets nothing.
    expect((await fetch(`${baseUrl}/__preview?id=${id}`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/__preview?id=${id}`)).status).toBe(404);
    expect(typeof revokePreviewLinks).toBe('function');
  });

  it('resolveRoute: revoked token is 410, editor session previews by id', async () => {
    const id = await create('resolve-me', new Date().toISOString(), 'draft');
    const { createPreviewToken } = await import('../../src/server/services/content/preview-service.js');
    const { resolveRoute } = await import('../../src/server/services/themes/route-resolver.js');
    const token = await createPreviewToken(db(), id);
    const url = new URL(`http://x/__preview?token=${encodeURIComponent(token)}`);
    expect((await resolveRoute(url)).status).toBe(200);
    await revokePreviewLinks(db(), id);
    const r = await resolveRoute(url);
    expect(r.status).toBe(410);
    expect(r.preview).toBe(true);
    const byId = new URL(`http://x/__preview?id=${id}`);
    expect((await resolveRoute(byId)).status).toBe(404);
    expect((await resolveRoute(byId, { user: { roleId: 'editor', permissions: ['posts:update', 'posts:edit-others'] } })).status).toBe(200);
    // posts:update alone (a contributor) must not preview another author's draft.
    expect((await resolveRoute(byId, { user: { roleId: 'contributor', permissions: ['posts:update'] } })).status).toBe(404);
    expect((await resolveRoute(byId, { user: { roleId: 'subscriber', permissions: [] } })).status).toBe(404);
  });

  it('a full batch of blocked posts does not starve newer due posts', async () => {
    const { posts, siteSettings, users } = schemaFor(db());
    const admin = await execGet(db().select({ id: users.id }).from(users));
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const row = (slug: string, atMs: number) => ({
      id: randomUUID(), postTypeSlug: 'post', title: slug, slug, contentBlocks: '[]',
      authorId: admin!.id, status: 'scheduled' as const,
      publishedAt: new Date(atMs).toISOString(),
      createdAt: new Date(atMs).toISOString(), updatedAt: new Date(atMs).toISOString(),
    });
    // 100 oldest due posts all need attention (a full batch), then one healthy due post.
    const blocked = Array.from({ length: 100 }, (_, i) => row(`blocked-${i}`, base + i * 1000));
    const healthy = row('healthy-after-blocked', base + 200_000);
    await execRun(db().insert(posts).values([...blocked, healthy]));
    const failureRows = blocked.map((p) => ({
      key: `schedule_state:${p.id}`,
      value: JSON.stringify({ attempts: 4, error: 'boom', nextAttemptAt: null, needsAttention: true }),
      isPublic: false,
    }));
    await execRun(db().insert(siteSettings).values(failureRows));
    expect(await publishDueScheduledPosts(db(), '2026-01-02T00:00:00.000Z')).toBe(1);
    expect(await statusOf(healthy.id)).toBe('published');
    expect(await statusOf(blocked[0]!.id)).toBe('scheduled');
  });

  it('a due post by an inactive author is never flipped to published, even briefly', async () => {
    const { posts, users } = schemaFor(db());
    const admin = await execGet(db().select().from(users));
    const authorId = randomUUID();
    await execRun(db().insert(users).values({
      ...admin!, id: authorId, username: 'gone-author', email: 'gone@example.com',
      displayName: 'Gone Author', wpId: null, status: 'suspended',
    }));
    const id = randomUUID();
    const stamp = '2026-02-01T00:00:00.000Z';
    await execRun(db().insert(posts).values({
      id, postTypeSlug: 'post', title: 'gone-author-post', slug: 'gone-author-post',
      contentBlocks: '[]', authorId, status: 'scheduled', publishedAt: stamp,
      createdAt: stamp, updatedAt: stamp,
    }));
    expect(await publishDueScheduledPosts(db(), '2026-02-02T00:00:00.000Z')).toBe(0);
    const { eq } = await import('drizzle-orm');
    const after = await execGet(db().select().from(posts).where(eq(posts.id, id)));
    expect(after?.status).toBe('scheduled');
    // Untouched row: it was checked before any publish flip, not flipped and reverted.
    expect(after?.updatedAt).toBe(stamp);
    expect(after?.publishedAt).toBe(stamp);
    expect(await getScheduleFailure(db(), id)).toMatchObject({ attempts: 1, needsAttention: false });
  });

  it('one post whose expiry hook fails does not stop the rest of the expiry sweep', async () => {
    const first = await create('expiry-first', new Date().toISOString(), 'published');
    const second = await create('expiry-second', new Date().toISOString(), 'published');
    await setPostExpiry(db(), first, { at: '2026-06-01T00:00:00.000Z', action: 'draft' });
    await setPostExpiry(db(), second, { at: '2026-06-01T00:00:00.000Z', action: 'archived' });
    pluginEngine.hooks.on<{ postId: string; source?: string }>('transition_post_status', (p) => {
      if (p.postId === first && p.source === 'scheduler') throw new Error('expiry hook exploded');
    }, 10, 'expiry-hook-test');
    expect(await expireDuePosts(db(), '2026-06-02T00:00:00.000Z')).toBe(2);
    expect(await statusOf(first)).toBe('draft');
    expect(await statusOf(second)).toBe('archived');
    expect(await getPostExpiry(db(), second)).toBeNull();
  });

  it('concurrent preview revokes each move the epoch, and only the newest links work', async () => {
    const id = await create('preview-race', new Date().toISOString(), 'draft');
    const before = await createPreviewToken(db(), id);
    const epochs = await Promise.all([revokePreviewLinks(db(), id), revokePreviewLinks(db(), id)]);
    expect([...epochs].sort()).toEqual([1, 2]);
    expect(await verifyPreviewToken(db(), before)).toBeNull();
    const after = await createPreviewToken(db(), id);
    expect(await verifyPreviewToken(db(), after)).toBe(id);
  });
});
