import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Task 61 (CMS-TAX-001) leftovers without a migration: parent/reference
// integrity for terms and hierarchical posts. A parent, term or featured
// image that does not exist (or belongs elsewhere) is a 422, never a
// dangling row or a 500; merging/deleting never leaves a child pointing
// at a row that is gone.
describe('hierarchy and reference integrity', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const codeOf = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
  const mkTerm = async (taxonomy: string, name: string, parentId?: string) =>
    ((await (await send('POST', `/api/v1/taxonomies/${taxonomy}/terms`, { name, parentId })).json()) as {
      data: { term: { id: string } };
    }).data.term.id;
  const mkPost = async (type: string, title: string, extra: Record<string, unknown> = {}) => {
    const res = await send('POST', `/api/v1/content/${type}`, { title, ...extra });
    return { res, id: ((await res.clone().json()) as { data?: { post?: { id: string } } }).data?.post?.id ?? '' };
  };
  const parentOfTerm = async (id: string) => {
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    return (await sql.all('SELECT parent_id FROM terms WHERE id = ?', [id]))[0] as { parent_id: string | null };
  };
  const parentOfPost = async (id: string) => {
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    return (await sql.all('SELECT parent_id FROM posts WHERE id = ?', [id]))[0] as { parent_id: string | null };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-hierarchy-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'T', adminUsername: 'admin', adminEmail: 'a@t.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@t.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('listing terms of an unknown taxonomy is 404, like creating one', async () => {
    const res = await send('GET', '/api/v1/taxonomies/nope/terms');
    expect(res.status).toBe(404);
    expect(await codeOf(res)).toBe('TAXONOMY_NOT_FOUND');
  });

  it('creating a term under a missing or foreign-taxonomy parent is 422', async () => {
    const tag = await mkTerm('post_tag', 'Foreign Parent Tag');
    const missing = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'Orphan Cat', parentId: 'does-not-exist' });
    expect(missing.status).toBe(422);
    expect(await codeOf(missing)).toBe('PARENT_INVALID');
    const foreign = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'Cross Cat', parentId: tag });
    expect(foreign.status).toBe(422);
    expect(await codeOf(foreign)).toBe('PARENT_INVALID');
  });

  it('creating a term with a parent in a flat taxonomy is 422, not silently dropped', async () => {
    const tag = await mkTerm('post_tag', 'Flat Parent Tag');
    const res = await send('POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Child Tag', parentId: tag });
    expect(res.status).toBe(422);
    expect(await codeOf(res)).toBe('NOT_HIERARCHICAL');
  });

  it('merging a term into its own child re-parents the child instead of dangling', async () => {
    const top = await mkTerm('category', 'Merge Top');
    const mid = await mkTerm('category', 'Merge Mid', top);
    const leaf = await mkTerm('category', 'Merge Leaf', mid);
    expect((await send('POST', `/api/v1/taxonomies/terms/${mid}/merge`, { targetId: leaf })).status).toBe(200);
    expect(await parentOfTerm(leaf)).toEqual({ parent_id: top });
  });

  it('deleting a term with reassign to its own child re-parents the child', async () => {
    const top = await mkTerm('category', 'Reassign Top');
    const mid = await mkTerm('category', 'Reassign Mid', top);
    const leaf = await mkTerm('category', 'Reassign Leaf', mid);
    expect((await send('DELETE', `/api/v1/taxonomies/terms/${mid}?reassignTo=${leaf}`)).status).toBe(200);
    expect(await parentOfTerm(leaf)).toEqual({ parent_id: top });
  });

  it('creating a page under a missing or other-type parent is 422', async () => {
    const post = await mkPost('post', 'Not A Page Parent');
    const missing = await send('POST', '/api/v1/content/page', { title: 'Orphan Page', parentId: 'does-not-exist' });
    expect(missing.status).toBe(422);
    expect(await codeOf(missing)).toBe('PARENT_INVALID');
    const foreign = await send('POST', '/api/v1/content/page', { title: 'Cross Page', parentId: post.id });
    expect(foreign.status).toBe(422);
    expect(await codeOf(foreign)).toBe('PARENT_INVALID');
  });

  it('moving a page under its own descendant is 422 PARENT_CYCLE', async () => {
    const top = await mkPost('page', 'Cycle Top');
    const mid = await mkPost('page', 'Cycle Mid', { parentId: top.id });
    const leaf = await mkPost('page', 'Cycle Leaf', { parentId: mid.id });
    const res = await send('PATCH', `/api/v1/content/page/${top.id}`, { parentId: leaf.id });
    expect(res.status).toBe(422);
    expect(await codeOf(res)).toBe('PARENT_CYCLE');
    expect(await parentOfPost(top.id)).toEqual({ parent_id: null });
  });

  it('moving a page under a missing or other-type parent is 422', async () => {
    const page = await mkPost('page', 'Move Me');
    const post = await mkPost('post', 'Wrong Type Parent');
    const missing = await send('PATCH', `/api/v1/content/page/${page.id}`, { parentId: 'does-not-exist' });
    expect(missing.status).toBe(422);
    expect(await codeOf(missing)).toBe('PARENT_INVALID');
    const foreign = await send('PATCH', `/api/v1/content/page/${page.id}`, { parentId: post.id });
    expect(foreign.status).toBe(422);
    expect(await codeOf(foreign)).toBe('PARENT_INVALID');
  });

  it('creating a post with an unknown term id is 422, not a 500', async () => {
    const res = await send('POST', '/api/v1/content/post', { title: 'Bad Term Post', termIds: ['does-not-exist'] });
    expect(res.status).toBe(422);
    expect(await codeOf(res)).toBe('TERM_INVALID');
  });

  it('updating a post with an unknown term id is 422 and keeps its terms', async () => {
    const term = await mkTerm('category', 'Kept Category');
    const post = await mkPost('post', 'Kept Terms Post', { termIds: [term] });
    expect(post.res.status).toBe(201);
    const res = await send('PATCH', `/api/v1/content/post/${post.id}`, { termIds: ['does-not-exist'] });
    expect(res.status).toBe(422);
    expect(await codeOf(res)).toBe('TERM_INVALID');
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    expect(await sql.all('SELECT term_id FROM post_terms WHERE post_id = ?', [post.id])).toEqual([{ term_id: term }]);
  });

  it('an unknown featured image id is 422 on create and on update, not a 500', async () => {
    const created = await send('POST', '/api/v1/content/post', { title: 'Bad Image Post', featuredImageId: 'does-not-exist' });
    expect(created.status).toBe(422);
    expect(await codeOf(created)).toBe('FEATURED_IMAGE_INVALID');
    const post = await mkPost('post', 'Image Update Post');
    const updated = await send('PATCH', `/api/v1/content/post/${post.id}`, { featuredImageId: 'does-not-exist' });
    expect(updated.status).toBe(422);
    expect(await codeOf(updated)).toBe('FEATURED_IMAGE_INVALID');
  });

  it('deleting a page moves its children up to its parent', async () => {
    const top = await mkPost('page', 'Delete Top');
    const mid = await mkPost('page', 'Delete Mid', { parentId: top.id });
    const leaf = await mkPost('page', 'Delete Leaf', { parentId: mid.id });
    expect((await send('DELETE', `/api/v1/content/page/${mid.id}`)).status).toBe(200);
    expect(await parentOfPost(leaf.id)).toEqual({ parent_id: top.id });
  });
});
