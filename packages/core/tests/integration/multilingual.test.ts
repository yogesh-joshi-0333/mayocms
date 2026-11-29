import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('Feature 8: Multilingual Content Management', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-i18n-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Multilingual Site',
        adminUsername: 'admin',
        adminEmail: 'admin@i18n.test',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@i18n.test', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('configures supported locales, creates/filters localized posts, links translations, and serves /fr/ SSR with hreflang', async () => {
    const locRes = await fetch(`${baseUrl}/api/v1/settings/locales`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ defaultLocale: 'en', supportedLocales: ['en', 'fr'] }),
    });
    expect(locRes.status).toBe(200);

    const enRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Hello World',
        slug: 'hello-en',
        locale: 'en',
        status: 'published',
      }),
    });
    expect(enRes.status).toBe(201);
    const enPost = ((await enRes.json()) as { data: { post: { id: string } } }).data.post;

    const frRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Bonjour le monde',
        slug: 'hello-fr',
        locale: 'fr',
        status: 'published',
      }),
    });
    expect(frRes.status).toBe(201);
    const frPost = ((await frRes.json()) as { data: { post: { id: string } } }).data.post;

    // Filter by ?locale=fr
    const frListRes = await fetch(`${baseUrl}/api/v1/content/post?locale=fr`, {
      headers: { Cookie: adminCookie },
    });
    const frListBody = (await frListRes.json()) as { data: { items: Array<{ id: string }> } };
    expect(frListBody.data.items.map((p) => p.id)).toEqual([frPost.id]);

    // Link translations
    const linkRes = await fetch(`${baseUrl}/api/v1/content/post/${enPost.id}/translations/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ targetPostId: frPost.id }),
    });
    expect(linkRes.status).toBe(200);

    const trRes = await fetch(`${baseUrl}/api/v1/content/post/${enPost.id}/translations`);
    const trBody = (await trRes.json()) as { data: { items: Array<{ locale: string }> } };
    expect(trBody.data.items.map((t) => t.locale).sort()).toEqual(['en', 'fr']);

    // Localized SSR route /fr/post/hello-fr sets Content-Language and Link hreflang headers
    const ssrRes = await fetch(`${baseUrl}/fr/post/hello-fr`);
    expect(ssrRes.status).toBe(200);
    expect(ssrRes.headers.get('content-language')).toBe('fr');
    expect(ssrRes.headers.get('link')).toContain('hreflang="en"');
    expect(ssrRes.headers.get('link')).toContain('hreflang="fr"');
  });
});
