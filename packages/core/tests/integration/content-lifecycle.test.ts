import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getLocaleConfig } from '../../src/server/services/content/i18n-service.js';
import { applyDueScheduledChanges, publishDueScheduledPosts } from '../../src/server/services/content/scheduler.js';
import {
  addReviewComment, getScheduledChange, listReviewComments, setScheduledChange,
} from '../../src/server/services/content/content-lifecycle.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

describe('content lifecycle: full revisions, autosave, lock, scheduled change, editorial', () => {
  let dir: string; let server: Server; let base = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  let cookie = ''; let cookie2 = ''; let adminId = ''; let editor2Id = '';
  const db = () => getDatabase(process.env.DATABASE_PATH).db;

  const send = async (method: string, path: string, body?: unknown, ck = cookie) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(ck ? { Cookie: ck } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json, headers: res.headers };
  };
  const login = async (email: string) => {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ email, password: 'SuperSecret123!' }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const makePost = async (slug: string, extra: Record<string, unknown> = {}) => {
    const r = await send('POST', '/api/v1/content/post', { title: slug, slug, status: 'published', contentBlocks: [{ type: 'paragraph', attrs: { text: 'one' } }], ...extra });
    expect(r.status).toBe(201);
    return r.json.data.post as Json;
  };
  const getPost = async (id: string) => (await send('GET', `/api/v1/content/post/${id}`)).json.data.post as Json;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-lifecycle-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const setup = await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Life', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
    }, '');
    expect([200, 201]).toContain(setup.status);
    cookie = await login('admin@example.com');
    adminId = (await send('GET', '/api/v1/auth/me')).json.data.user.id;
    // Second editor: copy of the admin row (same password hash and role).
    const { users } = schemaFor(db());
    const admin = await execGet(db().select().from(users));
    editor2Id = randomUUID();
    await execRun(db().insert(users).values({ ...admin, id: editor2Id, username: 'editor2', email: 'editor2@example.com', displayName: 'Editor Two', wpId: null }));
    cookie2 = await login('editor2@example.com');
  });

  afterAll(() => {
    server?.close(); closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('rejects an unknown field instead of silently dropping the body', async () => {
    // Sending `content` (the wrong name for `contentBlocks`) used to return 201 with an empty
    // post — silent data loss. The create/update schemas are strict now.
    const bad = await send('POST', '/api/v1/content/post', { title: 'Wrong field', slug: 'wrong-field', status: 'published', content: 'this body uses the wrong field name' });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.json)).toMatch(/[Uu]nknown field|content/);
    // A correct payload still works.
    const good = await send('POST', '/api/v1/content/post', { title: 'Right field', slug: 'right-field', status: 'published', contentBlocks: [{ type: 'paragraph', attrs: { text: 'ok' } }] });
    expect(good.status).toBe(201);
  });

  it('revision snapshot keeps excerpt, SEO, terms; restore brings them back; compare shows field changes', async () => {
    const cat = (await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' })).json.data.term;
    const post = await makePost('snap', { excerpt: 'old excerpt', seoTitle: 'Old SEO', seoDescription: 'old desc', termIds: [cat.id], isSticky: true });
    const patch = await send('PATCH', `/api/v1/content/post/${post.id}`, {
      title: 'snap v2', excerpt: 'new excerpt', seoTitle: 'New SEO', seoDescription: 'new desc', termIds: [], isSticky: false,
      contentBlocks: [{ type: 'paragraph', attrs: { text: 'two' } }],
    });
    expect(patch.status).toBe(200);
    const revs = (await send('GET', `/api/v1/content/post/${post.id}/revisions`)).json.data.items;
    expect(revs).toHaveLength(1);
    expect(revs[0].contentBlocks).toEqual([{ type: 'paragraph', attrs: { text: 'one' } }]);
    expect(revs[0].snapshot).toMatchObject({ excerpt: 'old excerpt', seoTitle: 'Old SEO', termIds: [cat.id] });

    const cmp = await send('GET', `/api/v1/content/post/${post.id}/revisions/${revs[0].id}/compare/current`);
    expect(cmp.status).toBe(200);
    expect(cmp.json.data.fieldChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'excerpt', before: 'old excerpt', after: 'new excerpt' }),
      expect.objectContaining({ field: 'seoTitle', before: 'Old SEO', after: 'New SEO' }),
    ]));

    const restore = await send('POST', `/api/v1/content/post/${post.id}/revisions/${revs[0].id}/restore`, {});
    expect(restore.status).toBe(200);
    const after = await getPost(post.id);
    expect(after).toMatchObject({ title: 'snap', excerpt: 'old excerpt', seoTitle: 'Old SEO', seoDescription: 'old desc', isSticky: true });
    expect(after.termIds ?? after.terms?.map((t: Json) => t.id)).toContain(cat.id);
    // Restoring archived the v2 state first, so it can be undone.
    const revs2 = (await send('GET', `/api/v1/content/post/${post.id}/revisions`)).json.data.items;
    expect(revs2[0].snapshot).toMatchObject({ excerpt: 'new excerpt' });
  });

  it('old title+blocks-only revision rows still list, compare and restore', async () => {
    const post = await makePost('legacy-rev');
    const { postRevisions } = schemaFor(db());
    const revId = randomUUID();
    await execRun(db().insert(postRevisions).values({
      id: revId, postId: post.id, authorId: adminId, title: 'legacy title',
      contentBlocks: JSON.stringify([{ type: 'paragraph', attrs: { text: 'legacy' } }]),
      createdAt: new Date().toISOString(),
    }));
    const revs = (await send('GET', `/api/v1/content/post/${post.id}/revisions`)).json.data.items;
    expect(revs[0].contentBlocks).toEqual([{ type: 'paragraph', attrs: { text: 'legacy' } }]);
    expect(revs[0].snapshot).toBeNull();
    const restore = await send('POST', `/api/v1/content/post/${post.id}/revisions/${revId}/restore`, {});
    expect(restore.status).toBe(200);
    expect((await getPost(post.id)).title).toBe('legacy title');
  });

  it('per-user autosave does not touch the post or revisions, flags staleness, clears on save', async () => {
    const post = await makePost('autosave-me');
    const before = await getPost(post.id);
    const put = await send('PUT', `/api/v1/content/post/${post.id}/autosave`, {
      title: 'work in progress', excerpt: 'wip', contentBlocks: [{ type: 'paragraph', attrs: { text: 'wip' } }],
      baseUpdatedAt: before.updatedAt,
    });
    expect(put.status).toBe(200);
    expect(put.json.data.autosave).toMatchObject({ title: 'work in progress', stale: false });
    expect((await getPost(post.id)).title).toBe('autosave-me');
    expect((await send('GET', `/api/v1/content/post/${post.id}/revisions`)).json.data.items).toHaveLength(0);
    // Another user has no autosave for this post.
    expect((await send('GET', `/api/v1/content/post/${post.id}/autosave`, undefined, cookie2)).json.data.autosave).toBeNull();
    // Invalid blocks are refused.
    expect((await send('PUT', `/api/v1/content/post/${post.id}/autosave`, { contentBlocks: [{ type: 'script', attrs: {} }] })).status).toBe(400);
    // Post saved elsewhere -> autosave is stale.
    await send('PATCH', `/api/v1/content/post/${post.id}`, { excerpt: 'changed elsewhere' }, cookie2);
    // (that PATCH was by editor2, so admin's autosave survives but is stale)
    const got = await send('GET', `/api/v1/content/post/${post.id}/autosave`);
    expect(got.json.data.autosave).toMatchObject({ title: 'work in progress', stale: true });
    // Saving as the autosave owner clears it.
    await send('PATCH', `/api/v1/content/post/${post.id}`, { excerpt: 'saved by owner' });
    expect((await send('GET', `/api/v1/content/post/${post.id}/autosave`)).json.data.autosave).toBeNull();
    // DELETE works too.
    await send('PUT', `/api/v1/content/post/${post.id}/autosave`, { title: 'again' });
    expect((await send('DELETE', `/api/v1/content/post/${post.id}/autosave`)).status).toBe(200);
    expect((await send('GET', `/api/v1/content/post/${post.id}/autosave`)).json.data.autosave).toBeNull();
    // Anonymous cannot autosave.
    expect((await send('PUT', `/api/v1/content/post/${post.id}/autosave`, { title: 'x' }, '')).status).toBe(401);
  });

  it('edit lock: heartbeat, conflict names the holder, release and expiry takeover', async () => {
    const post = await makePost('lock-me');
    const first = await send('POST', `/api/v1/content/post/${post.id}/lock`, {});
    expect(first.status).toBe(200);
    expect(first.json.data.lock).toMatchObject({ userId: adminId, mine: true });
    // Renewing my own lock is fine.
    expect((await send('POST', `/api/v1/content/post/${post.id}/lock`, {})).status).toBe(200);
    const clash = await send('POST', `/api/v1/content/post/${post.id}/lock`, {}, cookie2);
    expect(clash.status).toBe(409);
    expect(clash.json.error.code).toBe('POST_LOCKED');
    expect(clash.json.data?.lock ?? clash.json.error.details?.lock).toMatchObject({ displayName: expect.any(String) });
    const seen = await send('GET', `/api/v1/content/post/${post.id}/lock`, undefined, cookie2);
    expect(seen.json.data.lock).toMatchObject({ userId: adminId, mine: false });
    // Only the holder can release.
    expect((await send('DELETE', `/api/v1/content/post/${post.id}/lock`, undefined, cookie2)).status).toBe(409);
    expect((await send('DELETE', `/api/v1/content/post/${post.id}/lock`)).status).toBe(200);
    expect((await send('GET', `/api/v1/content/post/${post.id}/lock`)).json.data.lock).toBeNull();
    // An expired lock can be taken over.
    await send('POST', `/api/v1/content/post/${post.id}/lock`, {});
    const { siteSettings } = schemaFor(db());
    const rows = await execAll(db().select().from(siteSettings));
    const lockRow = rows.find((r: Json) => String(r.key).startsWith('post_lock:'));
    expect(lockRow).toBeTruthy();
    const value = JSON.parse(lockRow.value);
    value.expiresAt = new Date(Date.now() - 1000).toISOString();
    const { eq } = await import('drizzle-orm');
    await execRun(db().update(siteSettings).set({ value: JSON.stringify(value) }).where(eq(siteSettings.key, lockRow.key)));
    const takeover = await send('POST', `/api/v1/content/post/${post.id}/lock`, {}, cookie2);
    expect(takeover.status).toBe(200);
    expect(takeover.json.data.lock).toMatchObject({ userId: editor2Id, mine: true });
  });

  it('scheduled change: old version stays live, scheduler swaps it in and archives a revision', async () => {
    const post = await makePost('swap-me', { excerpt: 'before' });
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const put = await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, {
      at, title: 'swap-me v2', excerpt: 'after', contentBlocks: [{ type: 'paragraph', attrs: { text: 'v2' } }],
    });
    expect(put.status).toBe(200);
    expect(put.json.data.scheduledChange).toMatchObject({ at, title: 'swap-me v2' });
    expect((await getPost(post.id)).title).toBe('swap-me');
    expect((await send('GET', `/api/v1/content/post/${post.id}/scheduled-change`)).json.data.scheduledChange.title).toBe('swap-me v2');
    // Not due yet.
    await publishDueScheduledPosts(db(), new Date(Date.now() + 60_000).toISOString());
    expect((await getPost(post.id)).title).toBe('swap-me');
    // Due (server was off: catch-up).
    await publishDueScheduledPosts(db(), new Date(Date.now() + 7_200_000).toISOString());
    const after = await getPost(post.id);
    expect(after).toMatchObject({ title: 'swap-me v2', excerpt: 'after', status: 'published' });
    expect((await send('GET', `/api/v1/content/post/${post.id}/scheduled-change`)).json.data.scheduledChange).toBeNull();
    const revs = (await send('GET', `/api/v1/content/post/${post.id}/revisions`)).json.data.items;
    expect(revs[0]).toMatchObject({ title: 'swap-me' });
    expect(revs[0].snapshot).toMatchObject({ excerpt: 'before' });
    // Validation + cancel.
    expect((await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at: 'not-a-date', title: 'x' })).status).toBe(400);
    expect((await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at, contentBlocks: [{ type: 'script' }] })).status).toBe(400);
    await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at, title: 'never' });
    expect((await send('DELETE', `/api/v1/content/post/${post.id}/scheduled-change`)).status).toBe(200);
    expect((await send('GET', `/api/v1/content/post/${post.id}/scheduled-change`)).json.data.scheduledChange).toBeNull();
  });

  it('scheduled change for a post no longer published is dropped, not applied', async () => {
    const post = await makePost('swap-dropped');
    await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, {
      at: new Date(Date.now() + 3_600_000).toISOString(), title: 'should not appear',
    });
    await send('PATCH', `/api/v1/content/post/${post.id}`, { status: 'draft' });
    await publishDueScheduledPosts(db(), new Date(Date.now() + 7_200_000).toISOString());
    const after = await getPost(post.id);
    expect(after).toMatchObject({ title: 'swap-dropped', status: 'draft' });
    expect((await send('GET', `/api/v1/content/post/${post.id}/scheduled-change`)).json.data.scheduledChange).toBeNull();
  });

  it('editorial assignment and review comments', async () => {
    const post = await makePost('review-me', { status: 'pending' });
    expect((await send('PUT', `/api/v1/content/post/${post.id}/assignment`, { assigneeId: 'no-such-user' })).status).toBe(400);
    const put = await send('PUT', `/api/v1/content/post/${post.id}/assignment`, {
      assigneeId: editor2Id, note: 'Please check the intro', dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(put.status).toBe(200);
    expect(put.json.data.assignment).toMatchObject({ assigneeId: editor2Id, assigneeName: 'Editor Two', note: 'Please check the intro' });
    expect((await send('GET', `/api/v1/content/post/${post.id}/assignment`, undefined, cookie2)).json.data.assignment.assigneeId).toBe(editor2Id);

    const c1 = await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'Intro is too long.' }, cookie2);
    expect(c1.status).toBe(201);
    expect(c1.json.data.comment).toMatchObject({ body: 'Intro is too long.', authorName: 'Editor Two', resolved: false });
    expect((await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: '   ' })).status).toBe(400);
    expect((await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'x'.repeat(2001) })).status).toBe(400);
    const list = await send('GET', `/api/v1/content/post/${post.id}/review-comments`);
    expect(list.json.data.items).toHaveLength(1);
    const resolved = await send('PATCH', `/api/v1/content/post/${post.id}/review-comments/${c1.json.data.comment.id}`, { resolved: true });
    expect(resolved.status).toBe(200);
    expect(resolved.json.data.comment.resolved).toBe(true);
    expect((await send('PATCH', `/api/v1/content/post/${post.id}/review-comments/nope`, { resolved: true })).status).toBe(404);
    // Candidates for the editor picker: active people, name only, no email.
    const candidates = await send('GET', `/api/v1/content/post/${post.id}/assignment/candidates`, undefined, cookie2);
    expect(candidates.status).toBe(200);
    expect(candidates.json.data.items).toContainEqual({ id: editor2Id, displayName: 'Editor Two' });
    expect(JSON.stringify(candidates.json)).not.toContain('@example.com');
    expect((await send('GET', `/api/v1/content/post/${post.id}/assignment/candidates`, undefined, '')).status).toBe(401);
    // Clearing the assignment.
    expect((await send('DELETE', `/api/v1/content/post/${post.id}/assignment`)).status).toBe(200);
    expect((await send('GET', `/api/v1/content/post/${post.id}/assignment`)).json.data.assignment).toBeNull();
  });

  it('schedule-status reports expiry, scheduled change and assignment together', async () => {
    const post = await makePost('status-me');
    await send('PUT', `/api/v1/content/post/${post.id}/expiry`, { at: new Date(Date.now() + 86_400_000).toISOString(), action: 'archived' });
    await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at: new Date(Date.now() + 3_600_000).toISOString(), title: 'later' });
    await send('PUT', `/api/v1/content/post/${post.id}/assignment`, { assigneeId: editor2Id });
    const r = await send('GET', `/api/v1/content/post/${post.id}/schedule-status`);
    expect(r.status).toBe(200);
    expect(r.json.data.expiry).toMatchObject({ action: 'archived' });
    expect(r.json.data.scheduledChange).toMatchObject({ title: 'later' });
    expect(r.json.data.assignment).toMatchObject({ assigneeId: editor2Id });
  });

  // Claude review B1/N1: a contributor may not edit a published post directly,
  // so a scheduled change must not let them change the live page later either,
  // and the lifecycle routes need posts:update, not just any signed-in user.
  const makeUser = async (username: string, roleId: string) => {
    const { users } = schemaFor(db());
    const admin = await execGet(db().select().from(users).where((await import('drizzle-orm')).eq(users.id, adminId)));
    const id = randomUUID();
    await execRun(db().insert(users).values({
      ...admin, id, username, email: `${username}@example.com`, displayName: username, roleId, wpId: null,
    }));
    return { id, cookie: await login(`${username}@example.com`) };
  };
  const reassign = async (postId: string, authorId: string) => {
    const { posts } = schemaFor(db());
    const { eq } = await import('drizzle-orm');
    await execRun(db().update(posts).set({ authorId }).where(eq(posts.id, postId)));
  };

  it('contributor cannot schedule or cancel a change to their own published post', async () => {
    const contributor = await makeUser('contrib1', 'contributor');
    const post = await makePost('contrib-live');
    await reassign(post.id, contributor.id);
    // Direct edit of the live post is refused...
    expect((await send('PATCH', `/api/v1/content/post/${post.id}`, { title: 'hacked' }, contributor.cookie)).status).toBe(403);
    // ...so scheduling the same change for later is refused too.
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const put = await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at, title: 'hacked later' }, contributor.cookie);
    expect(put.status).toBe(403);
    expect((await send('GET', `/api/v1/content/post/${post.id}/scheduled-change`)).json.data.scheduledChange).toBeNull();
    // Nor can they cancel a change an editor planned.
    expect((await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at, title: 'editor plan' })).status).toBe(200);
    expect((await send('DELETE', `/api/v1/content/post/${post.id}/scheduled-change`, undefined, contributor.cookie)).status).toBe(403);
    expect((await send('GET', `/api/v1/content/post/${post.id}/scheduled-change`)).json.data.scheduledChange.title).toBe('editor plan');
    // A draft is fine to plan on: nothing goes live without publish rights.
    const draft = await makePost('contrib-draft', { status: 'draft' });
    await reassign(draft.id, contributor.id);
    expect((await send('PUT', `/api/v1/content/post/${draft.id}/scheduled-change`, { at, title: 'draft plan' }, contributor.cookie)).status).toBe(200);
  });

  it('lifecycle routes require posts:update, not just a signed-in user', async () => {
    const subscriber = await makeUser('sub1', 'subscriber');
    const post = await makePost('sub-own', { status: 'draft' });
    await reassign(post.id, subscriber.id);
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect((await send('PUT', `/api/v1/content/post/${post.id}/autosave`, { title: 'x' }, subscriber.cookie)).status).toBe(403);
    expect((await send('POST', `/api/v1/content/post/${post.id}/lock`, {}, subscriber.cookie)).status).toBe(403);
    expect((await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at, title: 'x' }, subscriber.cookie)).status).toBe(403);
    expect((await send('PUT', `/api/v1/content/post/${post.id}/assignment`, { assigneeId: editor2Id }, subscriber.cookie)).status).toBe(403);
    expect((await send('POST', `/api/v1/content/post/${post.id}/review-comments`, { body: 'hi' }, subscriber.cookie)).status).toBe(403);
  });

  it('scheduler drops a due change when requestedBy no longer may change the live post', async () => {
    const post = await makePost('swap-demoted');
    const at = new Date(Date.now() + 3_600_000).toISOString();
    // editor2 (super-admin copy) plans the change, then loses publish rights.
    expect((await send('PUT', `/api/v1/content/post/${post.id}/scheduled-change`, { at, title: 'demoted plan' }, cookie2)).status).toBe(200);
    const { users } = schemaFor(db());
    const { eq } = await import('drizzle-orm');
    await execRun(db().update(users).set({ roleId: 'contributor' }).where(eq(users.id, editor2Id)));
    try {
      await publishDueScheduledPosts(db(), new Date(Date.now() + 7_200_000).toISOString());
      expect((await getPost(post.id)).title).toBe('swap-demoted');
      expect((await send('GET', `/api/v1/content/post/${post.id}/scheduled-change`)).json.data.scheduledChange).toBeNull();
    } finally {
      await execRun(db().update(users).set({ roleId: 'super-admin' }).where(eq(users.id, editor2Id)));
    }
  });

  it('future-dated published is scheduled, not live (create and PATCH); bulk publish publishes now', async () => {
    const future = new Date(Date.now() + 7 * 24 * 3_600_000).toISOString();
    const created = await send('POST', '/api/v1/content/post', { title: 'future one', slug: 'future-one', status: 'published', publishedAt: future, contentBlocks: [] });
    expect(created.status).toBe(201);
    expect(created.json.data.post.status).toBe('scheduled');
    // Bulk "publish" is an explicit publish-now: it clamps the future date to
    // now instead of silently leaving the post scheduled (documented behaviour).
    const bulk = await send('POST', '/api/v1/content/post/bulk', { action: 'publish', ids: [created.json.data.post.id] });
    expect(bulk.json.data.ok).toBe(1);
    const bulked = await getPost(created.json.data.post.id);
    expect(bulked.status).toBe('published');
    expect(Date.parse(bulked.publishedAt)).toBeLessThanOrEqual(Date.now());
    const live = await makePost('live-then-future');
    const patched = await send('PATCH', `/api/v1/content/post/${live.id}`, { publishedAt: future });
    expect(patched.status).toBe(200);
    expect((await getPost(live.id)).status).toBe('scheduled');
  });

  it('revision restore drops a deleted featured image and parent; duplicate drops the password', async () => {
    const { mediaAssets, posts } = schemaFor(db());
    const { eq } = await import('drizzle-orm');
    const mediaId = randomUUID();
    await execRun(db().insert(mediaAssets).values({ id: mediaId, fileName: 'x.webp', originalName: 'x.png', mimeType: 'image/webp', fileSize: 1, variantsJson: '{}', uploadedBy: adminId })); // variantsJson: NOT NULL on Postgres only
    const parent = await makePost('restore-parent');
    const post = await makePost('restore-child', { featuredImageId: mediaId, parentId: parent.id });
    // Editing archives a revision whose snapshot carries the image + parent.
    expect((await send('PATCH', `/api/v1/content/post/${post.id}`, { title: 'restore-child v2', featuredImageId: null, parentId: null })).status).toBe(200);
    const revs = (await send('GET', `/api/v1/content/post/${post.id}/revisions`)).json.data.items;
    await execRun(db().delete(mediaAssets).where(eq(mediaAssets.id, mediaId)));
    await execRun(db().delete(posts).where(eq(posts.id, parent.id)));
    const restored = await send('POST', `/api/v1/content/post/${post.id}/revisions/${revs[0].id}/restore`, {});
    expect(restored.status).toBe(200);
    const after = await getPost(post.id);
    expect(after.featuredImageId ?? null).toBeNull();
    expect(after.parentId ?? null).toBeNull();

    const secret = await makePost('secret-copy-src', { visibility: 'password', password: 'open-sesame-1', isSticky: true });
    const dup = await send('POST', `/api/v1/content/post/${secret.id}/duplicate`, {});
    expect(dup.status).toBe(201);
    const copy = await getPost(dup.json.data.id);
    expect(copy.visibility).toBe('members');
    expect(copy.isSticky).toBe(false);
    const copyRow = await execGet(db().select().from(posts).where(eq(posts.id, dup.json.data.id)));
    expect(copyRow.postPasswordHash).toBeNull();
  });

  it('a refused post says which field is wrong and why', async () => {
    const tooLong = await send('POST', '/api/v1/content/post', { title: 'x'.repeat(251) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.json.error.message).toBe('Title must be at most 250 characters.');
  });

  it('review comments added at the same time are all kept, none overwritten', async () => {
    const postId = randomUUID();
    const author = { id: adminId, displayName: 'Admin' };
    const added = await Promise.all(
      Array.from({ length: 12 }, (_, i) => addReviewComment(db(), postId, author, `note ${i}`))
    );
    expect(added.every(Boolean)).toBe(true);
    const items = await listReviewComments(db(), postId);
    expect(items).toHaveLength(12);
    expect(new Set(items.map((c) => c.body)).size).toBe(12);
  });

  it('a replacement scheduled change set while the old one applies is not wiped', async () => {
    const post = await makePost('replace-during-apply');
    const dueAt = new Date(Date.now() - 60_000).toISOString();
    await setScheduledChange(db(), post.id, {
      at: dueAt, title: 'First plan title', requestedBy: adminId, createdAt: dueAt,
    });
    const applying = applyDueScheduledChanges(db(), new Date().toISOString());
    const replacementAt = new Date(Date.now() + 3_600_000).toISOString();
    await setScheduledChange(db(), post.id, {
      at: replacementAt, title: 'Replacement title', requestedBy: adminId,
      createdAt: new Date().toISOString(),
    });
    // Either ordering is correct: if the replacement landed before the
    // scheduler read the due plan it supersedes it (0 applied, old title);
    // if the scheduler had already read it, the old plan applies (1) and
    // the replacement must still be kept, never wiped by the clear.
    const applied = await applying;
    expect([0, 1]).toContain(applied);
    expect((await getPost(post.id)).title).toBe(applied === 1 ? 'First plan title' : post.title);
    const kept = await getScheduledChange(db(), post.id);
    expect(kept?.title).toBe('Replacement title');
    expect(kept?.at).toBe(replacementAt);
  });

  // SQLite only: the driver shows the SQL. Autosaves share the settings table, and this runs on every public page.
  it.skipIf(Boolean(process.env.DATABASE_URL))('reading the languages does not load the whole settings table', async () => {
    const client = getDatabase(process.env.DATABASE_PATH).sqlite as unknown as { prepare: (sql: string) => unknown };
    const prepare = vi.spyOn(client, 'prepare');
    await getLocaleConfig(db());
    const reads = prepare.mock.calls.map(([sql]) => sql).filter((q) => q.includes('site_settings'));
    prepare.mockRestore();
    expect(reads.length).toBeGreaterThan(0);
    for (const q of reads) expect(q).toMatch(/where/i);
  });
});
