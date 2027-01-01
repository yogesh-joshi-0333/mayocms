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
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

describe('wave3 content lane', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const H = () => ({ 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-wave3-content-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Wave3',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
      }),
    });
    expect(install.status).toBe(200);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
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

  const createPost = async (body: Record<string, unknown>) => {
    const res = await fetch(`${baseUrl}/api/v1/content/post`, { method: 'POST', headers: H(), body: JSON.stringify(body) });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };

  it('comments: a post with comments closed refuses core and WP-API comments, storing and firing nothing', async () => {
    const postId = await createPost({ title: 'Closed Comments', slug: 'closed-comments', status: 'published', commentsOpen: false });
    const fired: string[] = [];
    pluginEngine.hooks.on('comment_post', (p: { postId: string }) => { if (p.postId === postId) fired.push('comment_post'); }, 10, 'wave3-comments-test');

    const core = await fetch(`${baseUrl}/api/v1/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ postId, authorName: 'Visitor', authorEmail: 'v@example.com', content: 'Hello there' }),
    });
    expect(core.status).toBe(403);
    expect(((await core.json()) as { error: { code: string } }).error.code).toBe('COMMENTS_CLOSED');

    const wp = await fetch(`${baseUrl}/wp-json/wp/v2/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ post: postId, author_name: 'Visitor', author_email: 'v@example.com', content: 'Hello there' }),
    });
    expect(wp.status).toBe(403);
    expect(((await wp.json()) as { code: string }).code).toBe('rest_comment_closed');

    const list = await fetch(`${baseUrl}/api/v1/comments?postId=${postId}`, { headers: { Cookie: cookie } });
    expect(((await list.json()) as { data: { items: unknown[] } }).data.items).toEqual([]);
    expect(fired).toEqual([]);
  });

  it('comments: deleting a comment fires delete_comment once', async () => {
    const postId = await createPost({ title: 'Open Comments', slug: 'open-comments', status: 'published' });
    const made = await fetch(`${baseUrl}/api/v1/comments`, {
      method: 'POST',
      headers: H(),
      body: JSON.stringify({ postId, authorName: 'Admin', authorEmail: 'admin@example.com', content: 'First words' }),
    });
    expect(made.status).toBe(201);
    const commentId = ((await made.json()) as { data: { id: string } }).data.id;
    const fired: string[] = [];
    pluginEngine.hooks.on('delete_comment', (p: { commentId: string }) => { if (p.commentId === commentId) fired.push('delete_comment'); }, 10, 'wave3-comments-test');
    const gone = await fetch(`${baseUrl}/api/v1/comments/${commentId}`, { method: 'DELETE', headers: H() });
    expect(gone.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(fired).toEqual(['delete_comment']);
  });

  it('task 61: the default category survives prune-unused, bulk delete and WP-API delete', async () => {
    const mkTerm = async (name: string) => {
      const res = await fetch(`${baseUrl}/api/v1/taxonomies/category/terms`, { method: 'POST', headers: H(), body: JSON.stringify({ name }) });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { term: { id: string; wpId?: number } } }).data.term;
    };
    const news = await mkTerm('Wave3 News');
    const spare = await mkTerm('Wave3 Spare');
    const setDefault = await fetch(`${baseUrl}/api/v1/settings`, { method: 'PATCH', headers: H(), body: JSON.stringify({ defaultCategoryId: news.id }) });
    expect(setDefault.status).toBe(200);

    const preview = await fetch(`${baseUrl}/api/v1/taxonomies/category/terms/prune-unused`, { method: 'POST', headers: H(), body: JSON.stringify({}) });
    const previewTerms = ((await preview.json()) as { data: { terms: Array<{ id: string }> } }).data.terms;
    expect(previewTerms.map((t) => t.id)).not.toContain(news.id);
    const bulk = await fetch(`${baseUrl}/api/v1/taxonomies/terms/bulk-delete`, {
      method: 'POST', headers: H(), body: JSON.stringify({ ids: [news.id, spare.id] }),
    });
    const bulkData = ((await bulk.json()) as { data: { results: Array<{ id: string; ok: boolean; error?: string }> } }).data;
    expect(bulkData.results.find((r) => r.id === news.id)?.ok).toBe(false);
    expect(bulkData.results.find((r) => r.id === spare.id)?.ok).toBe(true);

    const wpList = await fetch(`${baseUrl}/wp-json/wp/v2/categories?slug=wave3-news`, { headers: { Cookie: cookie } });
    const wpId = ((await wpList.json()) as Array<{ id: number }>)[0]?.id;
    expect(wpId).toBeTruthy();
    const wpDelete = await fetch(`${baseUrl}/wp-json/wp/v2/categories/${wpId}?force=true`, { method: 'DELETE', headers: H() });
    expect(wpDelete.status).toBe(403);

    const prune = await fetch(`${baseUrl}/api/v1/taxonomies/category/terms/prune-unused`, { method: 'POST', headers: H(), body: JSON.stringify({ apply: true }) });
    expect(prune.status).toBe(200);
    const still = await fetch(`${baseUrl}/api/v1/taxonomies/terms/${news.id}`, { headers: { Cookie: cookie } });
    expect(still.status).toBe(200);
  });

  it('task 69: a saved pattern can be renamed and its blocks replaced', async () => {
    const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const made = await fetch(`${baseUrl}/api/v1/editor-patterns`, {
      method: 'POST', headers: H(), body: JSON.stringify({ name: 'Wave3 Intro', blocks: [para('Old intro')] }),
    });
    expect(made.status).toBe(201);
    const patternId = ((await made.json()) as { data: { pattern: { id: string } } }).data.pattern.id;
    const other = await fetch(`${baseUrl}/api/v1/editor-patterns`, {
      method: 'POST', headers: H(), body: JSON.stringify({ name: 'Wave3 Outro', blocks: [para('Outro')] }),
    });
    expect(other.status).toBe(201);

    const patched = await fetch(`${baseUrl}/api/v1/editor-patterns/${patternId}`, {
      method: 'PATCH', headers: H(), body: JSON.stringify({ name: 'Wave3 Intro v2', blocks: [para('New intro')] }),
    });
    expect(patched.status).toBe(200);
    const updated = ((await patched.json()) as { data: { pattern: { name: string; blocks: unknown[] } } }).data.pattern;
    expect(updated.name).toBe('Wave3 Intro v2');
    expect(JSON.stringify(updated.blocks)).toContain('New intro');

    const clash = await fetch(`${baseUrl}/api/v1/editor-patterns/${patternId}`, {
      method: 'PATCH', headers: H(), body: JSON.stringify({ name: 'wave3 outro' }),
    });
    expect(clash.status).toBe(400);
    const junk = await fetch(`${baseUrl}/api/v1/editor-patterns/${patternId}`, {
      method: 'PATCH', headers: H(), body: JSON.stringify({ blocks: [{ type: 'nope' }] }),
    });
    expect(junk.status).toBe(400);
    const missing = await fetch(`${baseUrl}/api/v1/editor-patterns/no-such-id`, {
      method: 'PATCH', headers: H(), body: JSON.stringify({ name: 'X' }),
    });
    expect(missing.status).toBe(404);

    const list = await fetch(`${baseUrl}/api/v1/editor-patterns`, { headers: { Cookie: cookie } });
    const names = ((await list.json()) as { data: { items: Array<{ name: string }> } }).data.items.map((i) => i.name);
    expect(names).toContain('Wave3 Intro v2');
    expect(names).not.toContain('Wave3 Intro');
  });

  it('task 56: saved content-list views are per-user and only hold list filters', async () => {
    const made = await fetch(`${baseUrl}/api/v1/content-views`, {
      method: 'POST', headers: H(),
      body: JSON.stringify({ name: 'My drafts', postType: 'post', query: { status: 'draft', sort: 'title', order: 'asc' } }),
    });
    expect(made.status).toBe(201);
    const view = ((await made.json()) as { data: { view: { id: string; query: Record<string, string> } } }).data.view;
    expect(view.query).toEqual({ status: 'draft', sort: 'title', order: 'asc' });

    const dup = await fetch(`${baseUrl}/api/v1/content-views`, {
      method: 'POST', headers: H(), body: JSON.stringify({ name: 'my DRAFTS', postType: 'post', query: { status: 'draft' } }),
    });
    expect(dup.status).toBe(400);
    const junk = await fetch(`${baseUrl}/api/v1/content-views`, {
      method: 'POST', headers: H(), body: JSON.stringify({ name: 'Junk', postType: 'post', query: { evil: 'x' } }),
    });
    expect(junk.status).toBe(400);
    const badValue = await fetch(`${baseUrl}/api/v1/content-views`, {
      method: 'POST', headers: H(), body: JSON.stringify({ name: 'Bad', postType: 'post', query: { status: 'nope' } }),
    });
    expect(badValue.status).toBe(400);

    const patched = await fetch(`${baseUrl}/api/v1/content-views/${view.id}`, {
      method: 'PATCH', headers: H(), body: JSON.stringify({ name: 'Drafts by title', query: { status: 'pending' } }),
    });
    expect(patched.status).toBe(200);

    // Another editor has their own views: this one is invisible and undeletable to them.
    const user = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST', headers: H(),
      body: JSON.stringify({ username: 'viewer2', email: 'viewer2@example.com', displayName: 'Viewer Two', password: 'Password123!', roleId: 'editor' }),
    });
    expect(user.status).toBe(201);
    const login2 = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'viewer2', password: 'Password123!' }),
    });
    const cookie2 = (login2.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const theirs = await fetch(`${baseUrl}/api/v1/content-views`, { headers: { Cookie: cookie2 } });
    expect(((await theirs.json()) as { data: { items: unknown[] } }).data.items).toEqual([]);
    const steal = await fetch(`${baseUrl}/api/v1/content-views/${view.id}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie2 },
    });
    expect(steal.status).toBe(404);

    const mine = await fetch(`${baseUrl}/api/v1/content-views?postType=post`, { headers: { Cookie: cookie } });
    const items = ((await mine.json()) as { data: { items: Array<{ name: string }> } }).data.items;
    expect(items.map((i) => i.name)).toEqual(['Drafts by title']);
    const gone = await fetch(`${baseUrl}/api/v1/content-views/${view.id}`, { method: 'DELETE', headers: H() });
    expect(gone.status).toBe(200);
  });
});
