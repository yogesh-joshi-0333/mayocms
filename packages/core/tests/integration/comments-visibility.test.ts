import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// Security follow-up F8: a comment can only be added to a post the visitor could read, and a reply only to an
// approved comment on the same post.
describe('comments only on posts the visitor can read', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as { data?: { id?: string; post?: { id: string } }; error?: { code: string } } };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email, password }) });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const comment = (who: string, postId: string, extra: Record<string, unknown> = {}) =>
    call(who, 'POST', '/api/v1/comments', { postId, authorName: 'Visitor', authorEmail: 'v@example.com', content: 'Hello', ...extra });

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-comments-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'C', adminUsername: 'owner', adminEmail: 'owner@c.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@c.test', 'Password123');
    expect((await call('owner', 'POST', '/api/v1/users', { username: 'sub', email: 'sub@c.test', displayName: 'sub', password: 'Password123!', roleId: 'subscriber' })).status).toBe(201);
    await login('sub', 'sub@c.test', 'Password123!');
    for (const [key, post] of Object.entries({
      open: { title: 'Open', slug: 'open', status: 'published' },
      other: { title: 'Other', slug: 'other', status: 'published' },
      draft: { title: 'Draft', slug: 'draft', status: 'draft' },
      members: { title: 'Members', slug: 'members', status: 'published', visibility: 'members' },
    })) {
      const created = await call('owner', 'POST', '/api/v1/content/post', post);
      expect(created.status, key).toBe(201);
      ids[key] = created.json.data!.post!.id;
    }
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('accepts a comment on a published public post', async () => {
    const first = await comment('', ids.open!);
    expect(first.status, JSON.stringify(first.json)).toBe(201);
  });

  it('refuses a comment on a draft, as a visitor and as a signed-in subscriber', async () => {
    for (const who of ['', 'sub']) {
      const res = await comment(who, ids.draft!);
      expect(res.status, `as ${who || 'visitor'}`).toBe(404);
      expect(res.json.error?.code).toBe('POST_NOT_FOUND');
    }
  });

  it('refuses a comment on a members-only post unless signed in', async () => {
    expect((await comment('', ids.members!)).status).toBe(404);
    expect((await comment('sub', ids.members!)).status).toBe(201);
  });

  it('WP comments API hides comments on members-only posts from anonymous callers (H2)', async () => {
    const marker = 'MEMBERS-ONLY-COMMENT-LEAK-CHECK';
    const made = await comment('owner', ids.members!, { content: marker }); // owner => approved at once
    expect(made.status).toBe(201);
    const list = await (await fetch(`${baseUrl}/wp-json/wp/v2/comments`)).text();
    expect(list).not.toContain(marker);
  });

  it('lets an editor-level user comment on a draft they are working on', async () => {
    expect((await comment('owner', ids.draft!)).status).toBe(201);
  });

  it('a custom role with comments:moderate counts as privileged; one without it does not', async () => {
    const mk = async (id: string, permissions: string[]) => {
      expect((await call('owner', 'POST', '/api/v1/users/roles', { id, name: id, permissions })).status, id).toBe(201);
      expect((await call('owner', 'POST', '/api/v1/users', { username: id, email: `${id}@c.test`, displayName: id, password: 'Password123!', roleId: id })).status, id).toBe(201);
      await login(id, `${id}@c.test`, 'Password123!');
    };
    await mk('moderator-x', ['comments:moderate']);
    await mk('plain-x', ['posts:read']);
    expect((await comment('moderator-x', ids.draft!)).status, 'moderator on a draft').toBe(201);
    expect((await comment('plain-x', ids.draft!)).status, 'plain role on a draft').toBe(404);
  });

  it('allows a reply only to an approved comment on the same post', async () => {
    const approved = await comment('owner', ids.open!); // privileged: approved at once
    expect(approved.status).toBe(201);
    const pending = await comment('', ids.open!); // visitor: waits for moderation
    expect(pending.json.data?.id).toBeTruthy();

    expect((await comment('', ids.open!, { parentId: approved.json.data!.id })).status).toBe(201);
    expect((await comment('', ids.other!, { parentId: approved.json.data!.id })).status, 'parent on another post').toBe(400);
    expect((await comment('', ids.open!, { parentId: pending.json.data!.id })).status, 'parent not approved').toBe(400);
    expect((await comment('', ids.open!, { parentId: 'does-not-exist' })).status, 'parent unknown').toBe(400);
  });
  it('the admin comment list is paged, with a total, and the page size is capped', async () => {
    type List = { data?: { items: Array<{ id: string }>; total: number; page: number; perPage: number } };
    const get = async (query: string) => (await (await fetch(`${baseUrl}/api/v1/comments${query}`, { headers: { Cookie: cookies.owner! } })).json()) as List;
    const first = await get('?perPage=2&page=1');
    expect(first.data?.items).toHaveLength(2);
    expect(first.data?.total).toBeGreaterThanOrEqual(4);
    expect(first.data).toMatchObject({ page: 1, perPage: 2 });
    const second = await get('?perPage=2&page=2');
    expect(second.data?.items.length).toBeGreaterThan(0);
    expect(second.data!.items.map((c) => c.id)).not.toContain(first.data!.items[0]!.id);
    expect((await get('?perPage=100000')).data?.perPage).toBe(200);
    expect((await get('?page=-3&perPage=abc')).data).toMatchObject({ page: 1, perPage: 50 });
  });

  it('answers 404, not 200, when a comment to change or delete does not exist (API-008)', async () => {
    const patch = await call('owner', 'PATCH', '/api/v1/comments/does-not-exist', { status: 'approved' });
    expect(patch.status).toBe(404);
    expect(patch.json.error?.code).toBe('COMMENT_NOT_FOUND');
    const del = await call('owner', 'DELETE', '/api/v1/comments/does-not-exist');
    expect(del.status).toBe(404);
    expect(del.json.error?.code).toBe('COMMENT_NOT_FOUND');
    const real = await comment('', ids.open!);
    expect((await call('owner', 'DELETE', `/api/v1/comments/${real.json.data!.id}`)).status).toBe(200);
  });

  it('an approved comment drops only its own post from the page cache (task 218 step 1)', async () => {
    publicRouteCache.invalidateAll();
    const cached = async (path: string) => (await fetch(`${baseUrl}${path}`)).headers.get('x-cache');
    // Warm both posts, then prove both are served from the cache.
    await cached('/post/open');
    await cached('/post/other');
    expect(await cached('/post/open')).toBe('HIT');
    expect(await cached('/post/other')).toBe('HIT');

    // A pending visitor comment changes nothing a visitor can see: both copies stay.
    expect((await comment('', ids.open!)).status).toBe(201);
    expect(await cached('/post/open')).toBe('HIT');
    expect(await cached('/post/other')).toBe('HIT');

    // The owner's comment is approved at once: its post is re-rendered, the other stays cached.
    expect((await comment('owner', ids.open!)).status).toBe(201);
    expect(await cached('/post/other')).toBe('HIT');
    expect(await cached('/post/open')).toBe('MISS');
    expect(await cached('/post/open')).toBe('HIT');
  });

  it('answers 400 for an unknown status filter, 200 for a known one', async () => {
    expect((await call('owner', 'GET', '/api/v1/comments?status=bogus')).status).toBe(400);
    expect((await call('owner', 'GET', '/api/v1/comments?status=approved')).status).toBe(200);
    expect((await call('owner', 'GET', '/api/v1/comments')).status).toBe(200);
  });
});
