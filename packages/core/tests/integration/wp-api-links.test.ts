import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// Scan B12: links in the WP API came from a `site_url` setting nothing writes, so they were always
// http://localhost:4444. They must use SITE_URL, like canonical links, the sitemap and the feed.
describe('WP API links use SITE_URL (scan B12)', () => {
  const SITE = 'https://blog.example.test';
  let server: Server;
  let baseUrl: string;
  let tempDir: string;
  let cookie: string;
  const prev = { dir: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, url: process.env.SITE_URL };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'mayo-wplinks-'));
    process.env.MAYO_SITE_DIR = tempDir;
    process.env.DATABASE_PATH = join(tempDir, 'data', 'mayo.db');
    process.env.SITE_URL = `${SITE}/`;
    loadEnvConfig(true);
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Links', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [key, value] of [['MAYO_SITE_DIR', prev.dir], ['DATABASE_PATH', prev.db], ['SITE_URL', prev.url]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    loadEnvConfig(true);
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('discovery index and settings report SITE_URL', async () => {
    const index = (await (await fetch(`${baseUrl}/wp-json`)).json()) as { url: string };
    expect(index.url).toBe(SITE);
    const settings = (await (await fetch(`${baseUrl}/wp-json/wp/v2/settings`, { headers: { Cookie: cookie } })).json()) as { url: string };
    expect(settings.url).toBe(SITE);
  });

  it('post links in list, create, single and delete use SITE_URL', async () => {
    const created = await fetch(`${baseUrl}/wp-json/wp/v2/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Hello links', slug: 'hello-links', status: 'publish', content: '<p>Hi</p>' }),
    });
    expect(created.status).toBe(201);
    const post = (await created.json()) as { id: number; link: string };
    expect(post.link).toBe(`${SITE}/post/hello-links`);

    const list = (await (await fetch(`${baseUrl}/wp-json/wp/v2/posts`)).json()) as Array<{ link: string }>;
    expect(list[0]?.link).toBe(`${SITE}/post/hello-links`);

    const single = (await (await fetch(`${baseUrl}/wp-json/wp/v2/posts/${post.id}`)).json()) as { link: string };
    expect(single.link).toBe(`${SITE}/post/hello-links`);

    const del = (await (await fetch(`${baseUrl}/wp-json/wp/v2/posts/${post.id}?force=true`, { method: 'DELETE', headers: { Cookie: cookie } })).json()) as { previous: { link: string } };
    expect(del.previous.link).toBe(`${SITE}/post/hello-links`);
  });
});
