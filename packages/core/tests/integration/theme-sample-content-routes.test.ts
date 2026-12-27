import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

function extractCookie(h: string | null): string {
  return h ? (h.split(';')[0] ?? '') : '';
}

function makeZip(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content, 'utf8'));
  return zip.toBuffer();
}

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const SAMPLE = JSON.stringify({
  version: 1,
  terms: [{ taxonomy: 'category', slug: 'demo-news', name: 'Demo news' }],
  posts: [
    { type: 'page', slug: 'demo-about', title: 'About this demo', content: doc('About') },
    { type: 'post', slug: 'demo-hello', title: 'Hello from the demo', content: doc('Hi'), terms: ['category:demo-news'] },
  ],
});

describe('Theme sample content: preview, add and remove over the API', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-theme-sample-'));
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
      body: JSON.stringify({ siteTitle: 'Sample Test', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' }),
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
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function upload(slug: string, sample?: string) {
    const files: Record<string, string> = {
      [`${slug}/theme.json`]: JSON.stringify({ slug, name: 'Sample', version: '1.0.0', type: 'template' }),
      [`${slug}/index.html`]: '<!doctype html><html><body><main>x</main></body></html>',
    };
    if (sample !== undefined) files[`${slug}/sample-content.json`] = sample;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(makeZip(files))], { type: 'application/zip' }), 't.zip');
    return fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: adminCookie }, body: form });
  }

  const call = (method: string, slug: string, cookie: string | null = adminCookie) =>
    fetch(`${baseUrl}/api/v1/themes/${slug}/sample-content`, { method, headers: cookie ? { Cookie: cookie } : {} });

  /** Items of the file the site already has (the preview lists them as skipped). */
  async function present(slug: string): Promise<string[]> {
    const body = (await (await call('GET', slug)).json()) as { data: { plan: { skipped: string[] } } };
    return body.data.plan.skipped;
  }

  it('says there is nothing to add when the theme has no file', async () => {
    expect((await upload('plain-theme')).status).toBe(201);
    const res = await call('GET', 'plain-theme');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { available: boolean } }).data.available).toBe(false);
    expect((await call('POST', 'plain-theme')).status).toBe(404);
  });

  it('shows the plan, adds once, adds nothing twice, and removes what was added', async () => {
    expect((await upload('demo-theme', SAMPLE)).status).toBe(201);

    const preview = (await (await call('GET', 'demo-theme')).json()) as { data: { available: boolean; plan: { addPages: number; addPosts: number; addTerms: number } } };
    expect(preview.data.available).toBe(true);
    expect(preview.data.plan).toMatchObject({ addPages: 1, addPosts: 1, addTerms: 1 });
    expect(await present('demo-theme')).toEqual([]);

    const add = await call('POST', 'demo-theme');
    expect(add.status).toBe(200);
    expect((await present('demo-theme')).sort()).toEqual(['category:demo-news', 'page:demo-about', 'post:demo-hello']);

    const again = (await (await call('POST', 'demo-theme')).json()) as { data: { plan: { addPages: number; addPosts: number } } };
    expect(again.data.plan.addPages + again.data.plan.addPosts).toBe(0);

    const gone = await call('DELETE', 'demo-theme');
    expect(gone.status).toBe(200);
    expect(((await gone.json()) as { data: { removed: number } }).data.removed).toBe(2);
    expect(await present('demo-theme')).toEqual([]);
  });

  it('refuses a broken file in plain words, a missing theme, the built-in theme and a bad name', async () => {
    expect((await upload('broken-sample', '{"version":2}')).status).toBe(201);
    const bad = await call('GET', 'broken-sample');
    expect(bad.status).toBe(422);
    expect(JSON.stringify(await bad.json())).toContain('sample content file is not valid');
    expect((await call('GET', 'no-such-theme')).status).toBe(404);
    expect((await call('GET', 'default')).status).toBe(404);
    expect((await call('GET', '..%2Fx')).status).toBeGreaterThanOrEqual(400);
  });

  it('is for signed-in managers only', async () => {
    for (const method of ['GET', 'POST', 'DELETE']) {
      expect([401, 403]).toContain((await call(method, 'demo-theme', null)).status);
    }
  });
});
