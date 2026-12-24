import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import sharp from 'sharp';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import {
  getHomeFeedPosts,
  getPublishedPosts,
  getPublishedPostsByTerm,
  searchPublishedPosts,
} from '../../src/server/services/content/public-content-service.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Featured image on a post', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-featured-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Media Test Site',
        adminUsername: 'admin',
        adminEmail: 'admin@media.test',
        adminPassword: 'Password123',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@media.test', password: 'Password123' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('is returned with the post once chosen, and can be removed again', async () => {
    const headers = { 'Content-Type': 'application/json', Cookie: adminCookie };
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#2563eb' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'hero.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Cookie: adminCookie }, body: form });
    expect(up.status).toBe(201);
    const media = ((await up.json()) as { data: { id: string } }).data;

    const created = await fetch(`${baseUrl}/api/v1/content/post`, { method: 'POST', headers, body: JSON.stringify({ title: 'With image', status: 'draft', contentBlocks: [] }) });
    const postId = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;
    const read = async () =>
      ((await (await fetch(`${baseUrl}/api/v1/content/post/${postId}`, { headers })).json()) as {
        data: { post: { featuredImageId: string | null; featuredImageUrl: string | null } };
      }).data.post;

    expect(await read()).toMatchObject({ featuredImageId: null, featuredImageUrl: null });

    expect((await fetch(`${baseUrl}/api/v1/content/post/${postId}`, { method: 'PATCH', headers, body: JSON.stringify({ featuredImageId: media.id }) })).status).toBe(200);
    const chosen = await read();
    expect(chosen.featuredImageId).toBe(media.id);
    expect(chosen.featuredImageUrl).toMatch(/^\/uploads\/.+/);

    expect((await fetch(`${baseUrl}/api/v1/content/post/${postId}`, { method: 'PATCH', headers, body: JSON.stringify({ featuredImageId: null }) })).status).toBe(200);
    expect(await read()).toMatchObject({ featuredImageId: null, featuredImageUrl: null });
  });

  it('is on the post in every public list, not only on the single post (R0)', async () => {
    const headers = { 'Content-Type': 'application/json', Cookie: adminCookie };
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#16a34a' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'cover.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Cookie: adminCookie }, body: form });
    expect(up.status).toBe(201);
    const media = ((await up.json()) as { data: { id: string } }).data;

    const term = await fetch(`${baseUrl}/api/v1/taxonomies/category/terms`, { method: 'POST', headers, body: JSON.stringify({ name: 'Covers', slug: 'covers' }) });
    const termId = ((await term.json()) as { data: { term: { id: string } } }).data.term.id;
    // Only a featured image: no image block, so the list DTO is the only place a theme can find the picture.
    const body = { status: 'published', contentBlocks: [], termIds: [termId] };
    const withCover = await fetch(`${baseUrl}/api/v1/content/post`, { method: 'POST', headers, body: JSON.stringify({ ...body, title: 'Quokka cover', slug: 'quokka-cover', featuredImageId: media.id }) });
    expect(withCover.status, await withCover.clone().text()).toBe(201);
    const without = await fetch(`${baseUrl}/api/v1/content/post`, { method: 'POST', headers, body: JSON.stringify({ ...body, title: 'Quokka plain', slug: 'quokka-plain' }) });
    expect(without.status, await without.clone().text()).toBe(201);

    const check = (list: Array<{ slug: string; featuredImageUrl?: string | null }>) => {
      expect(list.find((p) => p.slug === 'quokka-cover')?.featuredImageUrl).toMatch(/^\/uploads\/.+/);
      expect(list.find((p) => p.slug === 'quokka-plain')?.featuredImageUrl).toBeNull();
    };
    check(await getHomeFeedPosts());
    check(await getPublishedPosts('post'));
    check((await getPublishedPostsByTerm('category', 'covers')).items);
    check(await searchPublishedPosts('quokka'));
  });
});
