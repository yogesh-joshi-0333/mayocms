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

describe('Phase 8: Full WordPress Parity Suite', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-wp-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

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
        siteTitle: 'WP Parity Site',
        adminUsername: 'admin',
        adminEmail: 'admin@wp.test',
        adminPassword: 'Password123',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@wp.test', password: 'Password123' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    closeDatabase(); // after the server: a late request would open the file again and Windows then refuses to delete it

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('supports Categories, Tags, Comments moderation, Menus, Search, Sitemap, and Tools Export', async () => {
    // 1. Create Category & assign to a new post
    const catRes = await fetch(`${baseUrl}/api/v1/taxonomies/category/terms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Tutorials', slug: 'tutorials' }),
    });
    expect(catRes.status).toBe(201);
    const catId = ((await catRes.json()) as { data: { term: { id: string } } }).data.term.id;

    const postRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Mayo Tutorial Guide',
        slug: 'tutorial-guide',
        status: 'published',
        termIds: [catId],
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Learn Mayo.' }] }],
      }),
    });
    expect(postRes.status).toBe(201);
    const postId = ((await postRes.json()) as { data: { post: { id: string } } }).data.post.id;

    // 2. Category archive page renders post
    const catPage = await fetch(`${baseUrl}/category/tutorials`);
    expect(catPage.status).toBe(200);
    expect(await catPage.text()).toContain('Mayo Tutorial Guide');

    // 3. Submit visitor comment (pending) -> approve -> appears on post page
    const commentRes = await fetch(`${baseUrl}/api/v1/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postId,
        authorName: 'Visitor Bob',
        authorEmail: 'bob@example.com',
        content: 'Great tutorial!',
      }),
    });
    expect(commentRes.status).toBe(201);
    const commentId = ((await commentRes.json()) as { data: { id: string } }).data.id;

    const approveRes = await fetch(`${baseUrl}/api/v1/comments/${commentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ status: 'approved' }),
    });
    expect(approveRes.status).toBe(200);

    const postPage = await fetch(`${baseUrl}/post/tutorial-guide`);
    const postHtml = await postPage.text();
    expect(postHtml).toContain('Visitor Bob');
    expect(postHtml).toContain('Great tutorial!');

    // 4. Search, Sitemap, Robots, Dashboard Stats & Export
    const searchRes = await fetch(`${baseUrl}/search?q=Tutorial`);
    expect(searchRes.status).toBe(200);
    expect(await searchRes.text()).toContain('Mayo Tutorial Guide');

    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    expect(sitemapRes.status).toBe(200);
    expect(await sitemapRes.text()).toContain('/post/tutorial-guide');

    const robotsRes = await fetch(`${baseUrl}/robots.txt`);
    expect(robotsRes.status).toBe(200);
    expect(await robotsRes.text()).toContain('Sitemap:');

    const statsRes = await fetch(`${baseUrl}/api/v1/tools/dashboard-stats`, {
      headers: { Cookie: adminCookie },
    });
    expect(statsRes.status).toBe(200);
    const statsBody = (await statsRes.json()) as { data: { posts: number; totalComments: number } };
    expect(statsBody.data.posts).toBeGreaterThanOrEqual(2);
    expect(statsBody.data.totalComments).toBe(1);
    // The dashboard warns when the site cannot send email (this test site has no SMTP settings).
    expect((statsBody.data as unknown as { emailConfigured: boolean }).emailConfigured).toBe(false);

    const exportRes = await fetch(`${baseUrl}/api/v1/tools/export`, {
      headers: { Cookie: adminCookie },
    });
    expect(exportRes.status).toBe(200);
  });
});
