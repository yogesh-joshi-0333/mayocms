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
import { getPublishedPosts } from '../../src/server/services/content/public-content-service.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('TASK 5: WordPress Statuses (pending, private, sticky) & Contributor Role', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let contribCookie: string;
  let editorCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-roles-'));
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
        siteTitle: 'Roles Test',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });

    const loginAdmin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginAdmin.headers.get('set-cookie'));

    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'contrib1',
        email: 'contrib1@example.com',
        displayName: 'Contributor One',
        password: 'Password123!',
        roleId: 'contributor',
      }),
    });

    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'editor1',
        email: 'editor1@example.com',
        displayName: 'Editor One',
        password: 'Password123!',
        roleId: 'editor',
      }),
    });

    const loginContrib = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'contrib1', password: 'Password123!' }),
    });
    contribCookie = extractCookie(loginContrib.headers.get('set-cookie'));

    const loginEditor = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'editor1', password: 'Password123!' }),
    });
    editorCookie = extractCookie(loginEditor.headers.get('set-cookie'));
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

  it('enforces contributor restrictions: can draft & submit pending, cannot publish or upload media', async () => {
    // Can create draft
    const draftRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: contribCookie },
      body: JSON.stringify({ title: 'Contrib Draft', slug: 'contrib-draft', status: 'draft' }),
    });
    expect(draftRes.status).toBe(201);
    const draftJson = (await draftRes.json()) as { data: { post: { id: string } } };

    // Can submit as pending
    const pendingRes = await fetch(`${baseUrl}/api/v1/content/post/${draftJson.data.post.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: contribCookie },
      body: JSON.stringify({ status: 'pending' }),
    });
    expect(pendingRes.status).toBe(200);

    // Cannot publish directly
    const pubFail = await fetch(`${baseUrl}/api/v1/content/post/${draftJson.data.post.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: contribCookie },
      body: JSON.stringify({ status: 'published' }),
    });
    expect(pubFail.status).toBe(403);

    // Cannot upload media
    const mediaForm = new FormData();
    mediaForm.append('file', new Blob([Buffer.from('hello')], { type: 'text/plain' }), 'test.txt');
    const mediaFail = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST',
      headers: { Cookie: contribCookie },
      body: mediaForm,
    });
    expect(mediaFail.status).toBe(403);

    // Editor can approve & publish the contributor's pending post
    const editorPub = await fetch(`${baseUrl}/api/v1/content/post/${draftJson.data.post.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: editorCookie },
      body: JSON.stringify({ status: 'published' }),
    });
    expect(editorPub.status).toBe(200);

    // Once published, the contributor cannot change it: an edit would go live without review.
    const postUrl = `${baseUrl}/api/v1/content/post/${draftJson.data.post.id}`;
    const asContrib = (method: string, url: string, body?: unknown) =>
      fetch(url, { method, headers: { 'Content-Type': 'application/json', Cookie: contribCookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect((await asContrib('PATCH', postUrl, { title: 'Phishing title' })).status).toBe(403);
    expect((await asContrib('PATCH', postUrl, { contentBlocks: [] })).status).toBe(403);
    expect((await asContrib('DELETE', postUrl)).status).toBe(403);
    const wpRes = await asContrib('POST', `${baseUrl}/wp-json/wp/v2/posts/${draftJson.data.post.id}`, { title: 'Phishing title' });
    expect(wpRes.status).toBe(403);
    const after = (await (await fetch(postUrl, { headers: { Cookie: editorCookie } })).json()) as { data: { post: { title: string } } };
    expect(after.data.post.title).toBe('Contrib Draft');
  });

  it('restricts private posts to authorized editors and orders sticky published posts first', async () => {
    const privRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Secret Private', slug: 'secret-private', status: 'private' }),
    });
    expect(privRes.status).toBe(201);

    // Anonymous cannot view private post
    expect((await fetch(`${baseUrl}/api/v1/content/post/secret-private`)).status).toBe(403);
    // Editor can view private post
    expect(
      (
        await fetch(`${baseUrl}/api/v1/content/post/secret-private`, {
          headers: { Cookie: editorCookie },
        })
      ).status
    ).toBe(200);

    // Create an older sticky post and a newer regular post
    await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Sticky Featured Post',
        slug: 'sticky-featured',
        status: 'published',
        isSticky: true,
        publishedAt: '2025-01-01T00:00:00.000Z',
      }),
    });
    await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Newer Regular Post',
        slug: 'newer-regular',
        status: 'published',
        isSticky: false,
        publishedAt: '2026-11-27T00:00:00.000Z',
      }),
    });

    const listed = await getPublishedPosts('post', 10);
    expect(listed[0]?.slug).toBe('sticky-featured');
  });
});
