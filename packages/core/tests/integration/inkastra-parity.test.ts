import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { publishDueScheduledPosts } from '../../src/server/services/content/scheduler.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { runCli } from '../../src/server/cli.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Phase 9: Inkastra Full Parity Suite', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-inkastra-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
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

    const installRes = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Inkastra Parity Test',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });
    expect(installRes.status).toBe(200);

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    expect(loginRes.status).toBe(200);
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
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

  it('imports WordPress WXR XML posts, pages, and categories via POST /api/v1/tools/import', async () => {
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/">
  <channel>
    <wp:category><wp:cat_name><![CDATA[Engineering]]></wp:cat_name><wp:category_nicename><![CDATA[engineering]]></wp:category_nicename></wp:category>
    <item>
      <title><![CDATA[Imported WXR Post]]></title>
      <wp:post_name><![CDATA[imported-wxr-post]]></wp:post_name>
      <wp:post_type><![CDATA[post]]></wp:post_type>
      <wp:status><![CDATA[publish]]></wp:status>
      <content:encoded><![CDATA[<p>Hello from WordPress WXR!</p>]]></content:encoded>
      <excerpt:encoded><![CDATA[WXR excerpt]]></excerpt:encoded>
      <category domain="category" nicename="engineering"><![CDATA[Engineering]]></category>
    </item>
    <item>
      <title><![CDATA[Imported WXR Page]]></title>
      <wp:post_name><![CDATA[imported-wxr-page]]></wp:post_name>
      <wp:post_type><![CDATA[page]]></wp:post_type>
      <wp:status><![CDATA[publish]]></wp:status>
      <content:encoded><![CDATA[<p>About imported page</p>]]></content:encoded>
    </item>
  </channel>
</rss>`;

    const importRes = await fetch(`${baseUrl}/api/v1/tools/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ format: 'wxr', content: wxr }),
    });
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      success: boolean;
      data: { importedPosts: number; importedPages: number; importedTerms: number };
    };
    expect(importJson.success).toBe(true);
    expect(importJson.data.importedPosts).toBe(1);
    expect(importJson.data.importedPages).toBe(1);
    expect(importJson.data.importedTerms).toBeGreaterThanOrEqual(1);

    const checkPost = await fetch(`${baseUrl}/api/v1/content/post/imported-wxr-post`);
    expect(checkPost.status).toBe(200);
  });

  it('publishes due scheduled posts automatically via publishDueScheduledPosts()', async () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();

    const dueRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Due Scheduled Post',
        slug: 'due-scheduled-post',
        status: 'scheduled',
        publishedAt: pastIso,
      }),
    });
    expect(dueRes.status).toBe(201);

    const futureRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Future Scheduled Post',
        slug: 'future-scheduled-post',
        status: 'scheduled',
        publishedAt: futureIso,
      }),
    });
    expect(futureRes.status).toBe(201);

    const { db } = getDatabase(dbPath);
    const count = await publishDueScheduledPosts(db);
    expect(count).toBe(1);

    const dueCheck = await fetch(`${baseUrl}/api/v1/content/post/due-scheduled-post`);
    expect(dueCheck.status).toBe(200);
    const dueJson = (await dueCheck.json()) as { data: { post: { status: string } } };
    expect(dueJson.data.post.status).toBe('published');

    const futureCheck = await fetch(`${baseUrl}/api/v1/content/post/future-scheduled-post`, {
      headers: { Cookie: adminCookie },
    });
    const futureJson = (await futureCheck.json()) as { data: { post: { status: string } } };
    expect(futureJson.data.post.status).toBe('scheduled');
  });

  it('supports Application Passwords for Basic Auth API access and revocation', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/auth/app-passwords`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'CI Integration', password: 'Password123!' }),
    });
    expect(createRes.status).toBe(201);
    const createJson = (await createRes.json()) as {
      data: { id: string; token: string };
    };
    const { id, token } = createJson.data;
    expect(token.length).toBeGreaterThan(10);

    const basicHeader = `Basic ${Buffer.from(`admin:${token}`).toString('base64')}`;
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: basicHeader },
    });
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { data: { user: { username: string } } };
    expect(meJson.data.user.username).toBe('admin');

    const delRes = await fetch(`${baseUrl}/api/v1/auth/app-passwords/${id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);

    const revokedRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: basicHeader },
    });
    expect(revokedRes.status).toBe(401);
  });

  it('supports hierarchical parentId on pages and emits save_post / deleted_post hooks', async () => {
    const events: string[] = [];
    pluginEngine.hooks.on(
      'save_post',
      (p: unknown) => {
        const payload = p as { postId?: string };
        events.push(`save:${payload.postId}`);
      },
      10,
      'test-inkastra'
    );
    pluginEngine.hooks.on(
      'deleted_post',
      (p: unknown) => {
        const payload = p as { postId?: string };
        events.push(`del:${payload.postId}`);
      },
      10,
      'test-inkastra'
    );

    const parentRes = await fetch(`${baseUrl}/api/v1/content/page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Parent Docs', slug: 'parent-docs', status: 'published' }),
    });
    expect(parentRes.status).toBe(201);
    const parentJson = (await parentRes.json()) as { data: { post: { id: string } } };
    const parentId = parentJson.data.post.id;

    const childRes = await fetch(`${baseUrl}/api/v1/content/page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Child Guide',
        slug: 'child-guide',
        parentId,
        status: 'published',
      }),
    });
    expect(childRes.status).toBe(201);
    const childJson = (await childRes.json()) as {
      data: { post: { id: string; parentId: string | null } };
    };
    expect(childJson.data.post.parentId).toBe(parentId);

    // Self-parenting should be rejected
    const selfRes = await fetch(`${baseUrl}/api/v1/content/page/${parentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ parentId }),
    });
    expect(selfRes.status).toBe(400);

    // Delete child
    const delRes = await fetch(`${baseUrl}/api/v1/content/page/${childJson.data.post.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);

    expect(events).toContain(`save:${parentId}`);
    // Hooks are fire-and-forget: earlier listeners (webhooks) may still be awaiting the database.
    await vi.waitFor(() => expect(events).toContain(`del:${childJson.data.post.id}`));
  });

  it('scaffolds themes and plugins and resets user password via CLI', async () => {
    const themeOut = await runCli(['scaffold:theme', 'custom-editorial'], { baseDir: tempBaseDir });
    expect(themeOut).toContain('custom-editorial');
    expect(existsSync(join(tempBaseDir, 'themes', 'custom-editorial', 'theme.json'))).toBe(true);

    const pluginOut = await runCli(['scaffold:plugin', 'seo-boost'], { baseDir: tempBaseDir });
    expect(pluginOut).toContain('seo-boost');
    const pluginEntry = readFileSync(
      join(tempBaseDir, 'plugins', 'seo-boost', 'index.cjs'),
      'utf8'
    );
    expect(pluginEntry).toContain('mountApiRouter');

    const resetOut = await runCli(['user:reset-password', 'admin', 'NewPassword999!'], {
      baseDir: tempBaseDir,
      dbPath,
    });
    expect(resetOut).toContain("Password reset for user 'admin'");

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'NewPassword999!' }),
    });
    expect(loginRes.status).toBe(200);
  });
});
