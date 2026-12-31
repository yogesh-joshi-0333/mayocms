import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Round 15 content/editor12: bulk comment moderation, moderator comment
// search/post filter with parent id, content list visibility + excerpt search.
describe('core r15 content/editor12', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  type Item = Record<string, unknown>;
  type Json = { data: { items: Item[]; total?: number; post: { id: string }; id?: string; ok?: number; failed?: number; results?: Array<{ id: string; ok: boolean; error?: string }> } };
  const json = async (res: Response) => (await res.json()) as Json;

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r15-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'R15', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    }, false);
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    expect(cookie).not.toBe('');
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const makePost = async (body: Record<string, unknown>) =>
    (await json(await send('POST', '/api/v1/content/post', body))).data.post.id as string;
  const comment = async (postId: string, authorName: string, content: string, parentId?: string) => {
    const res = await send('POST', '/api/v1/comments', {
      postId, authorName, authorEmail: `${authorName.toLowerCase()}@example.com`, content,
      ...(parentId ? { parentId } : {}),
    }, false);
    expect(res.status).toBe(201);
    return (await json(res)).data.id as string;
  };
  const comments = async (qs = '') =>
    (await json(await send('GET', `/api/v1/comments?perPage=50${qs}`))).data;

  it('moderator list: search is literal, postId filters, parentId is shown', async () => {
    const postA = await makePost({ title: 'Alpha Post', slug: 'alpha-post', status: 'published' });
    const postB = await makePost({ title: 'Beta Post', slug: 'beta-post', status: 'published' });
    const parent = await comment(postA, 'Ada', '100% sure about this');
    // Parent must be approved before a reply; admin approves it.
    expect((await send('PATCH', `/api/v1/comments/${parent}`, { status: 'approved' })).status).toBe(200);
    const reply = await comment(postA, 'Bob', 'a reply here', parent);
    await comment(postB, 'Cid', '1000 percent sure');

    const literal = await comments(`&search=${encodeURIComponent('100%')}`);
    expect(literal.items.map((c) => c.id)).toEqual([parent]);
    expect(literal.total).toBe(1);
    const byAuthor = await comments('&search=ada@example');
    expect(byAuthor.items.map((c) => c.id)).toEqual([parent]);
    const byPost = await comments(`&postId=${postB}`);
    expect(byPost.items.map((c) => c.authorName)).toEqual(['Cid']);
    const all = await comments(`&postId=${postA}`);
    expect(all.items.find((c) => c.id === reply)?.parentId).toBe(parent);
    expect(all.items.find((c) => c.id === parent)?.parentId).toBeNull();
    expect((await send('GET', `/api/v1/comments?search=${'x'.repeat(201)}`)).status).toBe(400);
  });

  it('bulk moderation: status and delete in one call, per-item results, validated', async () => {
    const postId = await makePost({ title: 'Spam Target', slug: 'spam-target', status: 'published' });
    const a = await comment(postId, 'SpamA', 'buy stuff now');
    const b = await comment(postId, 'SpamB', 'buy more stuff');
    const keep = await comment(postId, 'Real', 'genuine remark');

    expect((await send('POST', '/api/v1/comments/bulk', { ids: [a], action: 'bogus' })).status).toBe(400);
    expect((await send('POST', '/api/v1/comments/bulk', { ids: [], action: 'spam' })).status).toBe(400);
    expect((await send('POST', '/api/v1/comments/bulk', { ids: [a], action: 'spam' }, false)).status).toBe(401);

    const res = await send('POST', '/api/v1/comments/bulk', { ids: [a, b, a, 'missing-id'], action: 'spam' });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.data.ok).toBe(2);
    expect(body.data.failed).toBe(1);
    expect(body.data.results?.find((r) => r.id === 'missing-id')?.ok).toBe(false);
    const spam = await comments(`&status=spam&postId=${postId}`);
    expect(spam.items.map((c) => c.id).sort()).toEqual([a, b].sort());

    const del = await json(await send('POST', '/api/v1/comments/bulk', { ids: [a, b], action: 'delete' }));
    expect(del.data.ok).toBe(2);
    const left = await comments(`&postId=${postId}`);
    expect(left.items.map((c) => c.id)).toEqual([keep]);
  });

  it('content list: visibility filter is validated and search covers the excerpt', async () => {
    await makePost({ title: 'Open One', slug: 'open-one', status: 'published', excerpt: 'zebra summary' });
    await makePost({ title: 'Members One', slug: 'members-one', status: 'published', visibility: 'members', excerpt: 'zebra members' });

    const list = async (qs: string) =>
      (await json(await send('GET', `/api/v1/content/post?status=published&summary=1${qs}`))).data.items;
    const members = await list('&visibility=members');
    expect(members.map((p) => p.slug)).toEqual(['members-one']);
    const open = await list('&visibility=public&search=zebra');
    expect(open.map((p) => p.slug)).toEqual(['open-one']);
    const byExcerpt = await list('&search=zebra');
    expect(byExcerpt.map((p) => p.slug).sort()).toEqual(['members-one', 'open-one']);
    expect((await send('GET', '/api/v1/content/post?visibility=secret')).status).toBe(400);
  });
});
