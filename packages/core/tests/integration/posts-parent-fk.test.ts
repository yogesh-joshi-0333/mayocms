/**
 * Task 61: posts.parent_id is a foreign key with ON DELETE SET NULL as the
 * backstop. Deleting a parent still re-parents children in the app, and
 * restoring a revision whose parent or featured image has since been deleted
 * (or whose parent would now make a cycle) restores those links as null
 * instead of failing on the foreign key.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { rawQuery } from '../helpers/dialect.js';

const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: 'body' }] }];

describe('posts.parent_id foreign key: delete and revision restore', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function createPost(title: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await send('POST', '/api/v1/content/post', { title, status: 'draft', contentBlocks: blocks, ...extra });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  }

  async function getPost(id: string): Promise<{ parentId: string | null; featuredImageId: string | null }> {
    const res = await send('GET', `/api/v1/content/post/${id}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { post: { parentId: string | null; featuredImageId: string | null } } }).data.post;
  }

  async function firstRevisionId(postId: string): Promise<string> {
    const res = await send('GET', `/api/v1/content/post/${postId}/revisions`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { items: Array<{ id: string }> } }).data.items[0]!.id;
  }

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-parent-fk-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Parent FK',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('re-parents children on delete, and restores a revision with a deleted parent and featured image as nulls', async () => {
    const [admin] = await rawQuery('SELECT id FROM users LIMIT 1');
    await rawQuery(
      'INSERT INTO media_assets (id, file_name, original_name, mime_type, file_size, variants_json, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['media-fk-1', 'fk.webp', 'fk.png', 'image/webp', 10, '{}', admin!.id]
    );
    const grandparent = await createPost('Grandparent');
    const parent = await createPost('Parent', { parentId: grandparent });
    const child = await createPost('Child', { status: 'published', parentId: parent, featuredImageId: 'media-fk-1' });

    // Archive a revision whose snapshot points at the parent and the image.
    expect((await send('PATCH', `/api/v1/content/post/${child}`, { title: 'Child edited' })).status).toBe(200);
    const revisionId = await firstRevisionId(child);

    // Permanent delete: the child moves up to the grandparent, as before.
    expect((await send('DELETE', `/api/v1/content/post/${parent}`)).status).toBe(200);
    expect((await getPost(child)).parentId).toBe(grandparent);
    await rawQuery('DELETE FROM media_assets WHERE id = ?', ['media-fk-1']);

    const restored = await send('POST', `/api/v1/content/post/${child}/revisions/${revisionId}/restore`);
    expect(restored.status).toBe(200);
    const after = await getPost(child);
    expect(after.parentId).toBeNull();
    expect(after.featuredImageId).toBeNull();
  });

  it('restores a revision whose parent would now make a cycle as no parent', async () => {
    const a = await createPost('Cycle A');
    const b = await createPost('Cycle B', { status: 'published', parentId: a });
    expect((await send('PATCH', `/api/v1/content/post/${b}`, { title: 'Cycle B edited' })).status).toBe(200);
    const revisionId = await firstRevisionId(b);

    // Move B out, then put A under B: restoring B under A would close a cycle.
    expect((await send('PATCH', `/api/v1/content/post/${b}`, { parentId: null })).status).toBe(200);
    expect((await send('PATCH', `/api/v1/content/post/${a}`, { parentId: b })).status).toBe(200);

    const restored = await send('POST', `/api/v1/content/post/${b}/revisions/${revisionId}/restore`);
    expect(restored.status).toBe(200);
    expect((await getPost(b)).parentId).toBeNull();
  });

  it('refuses a self, cross-type or cycle parent through the WordPress API with 400', async () => {
    const pageRes = await send('POST', '/api/v1/content/page', { title: 'Wp Parent Page', status: 'draft', contentBlocks: blocks });
    expect(pageRes.status).toBe(201);
    const pageId = ((await pageRes.json()) as { data: { post: { id: string } } }).data.post.id;

    // Cross-type parent on create, and an unknown parent.
    expect((await send('POST', '/wp-json/wp/v2/posts', { title: 'Wp Cross', status: 'draft', parent: pageId })).status).toBe(400);
    expect((await send('POST', '/wp-json/wp/v2/posts', { title: 'Wp Unknown', status: 'draft', parent: 'no-such-post' })).status).toBe(400);

    const a = await createPost('Wp Cycle A');
    const b = await createPost('Wp Cycle B', { parentId: a });
    // Self parent, then a parent that would close a cycle, on update.
    expect((await send('POST', `/wp-json/wp/v2/posts/${a}`, { parent: a })).status).toBe(400);
    expect((await send('POST', `/wp-json/wp/v2/posts/${a}`, { parent: b })).status).toBe(400);
    expect((await getPost(a)).parentId).toBeNull();

    // A sound same-type parent still works through the WordPress API.
    const ok = await send('POST', '/wp-json/wp/v2/posts', { title: 'Wp Child', status: 'draft', parent: a });
    expect(ok.status).toBe(201);
  });
});
