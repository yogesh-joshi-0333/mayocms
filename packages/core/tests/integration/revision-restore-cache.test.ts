/**
 * Scan B14: restoring a revision must clear the page cache and update search,
 * and form changes must clear the page cache (pages embed forms).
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
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

const CACHED = { html: '<p>old page</p>', statusCode: 200, contentType: 'text/html' };

describe('scan B14: revision restore and form changes refresh cache and search', () => {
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
  const search = async (q: string) =>
    ((await (await fetch(`${baseUrl}/api/v1/search?q=${encodeURIComponent(q)}`)).json()) as {
      data: { items: Array<{ id: string }> };
    }).data.items;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b14-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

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
        siteTitle: 'B14',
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
    adminCookie = extractCookie(login.headers.get('set-cookie'));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    publicRouteCache.invalidateAll();
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('restoring a revision clears the page cache and puts the restored text in search', async () => {
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Aardvark original',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'zebracorn first body' }] }],
    });
    expect(created.status).toBe(201);
    const postId = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;

    expect(
      (await send('PATCH', `/api/v1/content/post/${postId}`, {
        title: 'Bumblebee edited',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'quokkafish second body' }] }],
      })).status
    ).toBe(200);
    expect((await search('aardvark')).map((i) => i.id)).not.toContain(postId);
    expect((await search('zebracorn')).map((i) => i.id)).not.toContain(postId);

    const revisions = (await (await send('GET', `/api/v1/content/post/${postId}/revisions`)).json()) as {
      data: { items: Array<{ id: string }> };
    };
    publicRouteCache.set('/post/aardvark-original', CACHED);

    const restored = await send('POST', `/api/v1/content/post/${postId}/revisions/${revisions.data.items[0]!.id}/restore`);
    expect(restored.status).toBe(200);

    expect(publicRouteCache.get('/post/aardvark-original')).toBeNull();
    expect((await search('aardvark')).map((i) => i.id)).toContain(postId);
    expect((await search('bumblebee')).map((i) => i.id)).not.toContain(postId);
    // The body is searched on every engine (SQLite FTS, PostgreSQL mayo_blocks_text, MySQL content_text).
    expect((await search('zebracorn')).map((i) => i.id)).toContain(postId);
    expect((await search('quokkafish')).map((i) => i.id)).not.toContain(postId);
  });

  it('changing the schema or the media library clears the page cache', async () => {
    publicRouteCache.set('/after-schema', CACHED);
    expect((await send('POST', '/api/v1/schema/post-types', { slug: 'cachetest', singularName: 'Cache test', pluralName: 'Cache tests' })).status).toBe(201);
    await new Promise((r) => setTimeout(r, 50));
    expect(publicRouteCache.get('/after-schema')).toBeNull();

    publicRouteCache.set('/after-media', CACHED);
    expect((await send('POST', '/api/v1/media/folders', { name: 'Cache folder' })).status).toBe(201);
    await new Promise((r) => setTimeout(r, 50));
    expect(publicRouteCache.get('/after-media')).toBeNull();
  });

  it('creating, editing and deleting a form clears the page cache', async () => {
    publicRouteCache.set('/contact', CACHED);
    const created = await send('POST', '/api/v1/forms', {
      name: 'Contact',
      slug: 'contact-b14',
      fields: [{ key: 'name', label: 'Name', type: 'text', required: true }],
      successMessage: 'Thanks!',
    });
    expect(created.status).toBe(201);
    expect(publicRouteCache.get('/contact')).toBeNull();
    const formId = ((await created.json()) as { data: { form: { id: string } } }).data.form.id;

    publicRouteCache.set('/contact', CACHED);
    const updated = await send('PUT', `/api/v1/forms/${formId}`, {
      name: 'Contact us',
      fields: [
        { key: 'name', label: 'Name', type: 'text', required: true },
        { key: 'phone', label: 'Phone', type: 'text', required: false },
      ],
    });
    expect(updated.status).toBe(200);
    expect(publicRouteCache.get('/contact')).toBeNull();

    publicRouteCache.set('/contact', CACHED);
    expect((await send('DELETE', `/api/v1/forms/${formId}`)).status).toBe(200);
    expect(publicRouteCache.get('/contact')).toBeNull();
  });
});
