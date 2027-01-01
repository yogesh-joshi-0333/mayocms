import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resolveRoute } from '../../src/server/services/themes/route-resolver.js';
import { expireDuePosts, setPostExpiry } from '../../src/server/services/content/scheduler.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

describe('wave2 content lane', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const H = () => ({ 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-wave2-content-'));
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
        siteTitle: 'Wave2',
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
    const { id } = ((await res.json()) as { data: { post: { id: string } } }).data.post;
    const me = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } });
    const authorId = ((await me.json()) as { data: { user: { id: string } } }).data.user.id;
    return { id, authorId };
  };

  it('task 60: session preview by id only for the author or edit-others holders', async () => {
    const post = await createPost({ title: 'Admin Secret Draft', slug: 'admin-secret-draft', status: 'draft' });
    const url = new URL(`http://site.test/__preview?id=${post.id}`);
    // A contributor (posts:update, no posts:edit-others) must not read another author's draft.
    const stranger = await resolveRoute(url, {
      user: { id: 'some-contributor', roleId: 'contributor', permissions: ['posts:read', 'posts:create', 'posts:update'] },
    });
    expect(stranger.status).toBe(404);
    expect(stranger.post).toBeUndefined();
    // The author and an editor still can.
    const own = await resolveRoute(url, {
      user: { id: post.authorId, roleId: 'author', permissions: ['posts:update'] },
    });
    expect(own.status).toBe(200);
    expect(own.post?.title).toBe('Admin Secret Draft');
    const editor = await resolveRoute(url, {
      user: { id: 'an-editor', roleId: 'editor', permissions: ['posts:update', 'posts:edit-others'] },
    });
    expect(editor.status).toBe(200);
  });

  it('task 71: post expiry fires save_post and transition_post_status once each', async () => {
    const post = await createPost({ title: 'Expiring Post', slug: 'expiring-post', status: 'published' });
    const seen: string[] = [];
    pluginEngine.hooks.on('save_post', (p: { postId: string }) => { if (p.postId === post.id) seen.push('save_post'); }, 10, 'wave2-expiry-test');
    pluginEngine.hooks.on('transition_post_status', (p: { postId: string }) => { if (p.postId === post.id) seen.push('transition_post_status'); }, 10, 'wave2-expiry-test');
    const { db } = getDatabase(process.env.DATABASE_PATH);
    await setPostExpiry(db, post.id, { at: new Date(Date.now() - 60_000).toISOString(), action: 'draft' });
    expect(await expireDuePosts(db)).toBe(1);
    await new Promise((r) => setTimeout(r, 50)); // let any un-awaited duplicate emit land
    expect(seen.sort()).toEqual(['save_post', 'transition_post_status']);
  });

  it('task 70: a post cannot be assigned to a suspended account', async () => {
    const post = await createPost({ title: 'Assign Me', slug: 'assign-me', status: 'draft' });
    const made = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: H(),
      body: JSON.stringify({ username: 'gone', email: 'gone@example.com', displayName: 'Gone', password: 'Password123!', roleId: 'author', status: 'suspended' }),
    });
    expect(made.status).toBe(201);
    const goneId = ((await made.json()) as { data: { user: { id: string } } }).data.user.id;
    const res = await fetch(`${baseUrl}/api/v1/content/post/${post.id}/assignment`, {
      method: 'PUT',
      headers: H(),
      body: JSON.stringify({ assigneeId: goneId }),
    });
    expect(res.status).toBe(400);
    const got = await fetch(`${baseUrl}/api/v1/content/post/${post.id}/assignment`, { headers: { Cookie: cookie } });
    expect(((await got.json()) as { data: { assignment: unknown } }).data.assignment).toBeNull();
  });
});
