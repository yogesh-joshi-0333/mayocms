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

describe('public form select fields', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-form-select-'));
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

  it('renders select fields as a dropdown with labels, and only accepts listed options', async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl }, body: JSON.stringify(body) });
    expect(
      (await post('/api/v1/forms', {
        name: 'Size survey',
        slug: 'size-survey',
        fields: [{ key: 'size', label: 'Your size', type: 'select', required: true, options: ['Small', 'Large'] }],
        successMessage: 'Thanks!',
      })).status
    ).toBe(201);
    expect(
      (await post('/api/v1/content/post', {
        title: 'Survey',
        slug: 'survey',
        status: 'published',
        contentBlocks: [{ type: 'form', attrs: { formSlug: 'size-survey' } }],
      })).status
    ).toBe(201);

    const html = await (await fetch(`${baseUrl}/post/survey`)).text();
    expect(html).toMatch(/<select[^>]*name="size"/);
    expect(html).toMatch(/<option[^>]*value="Large"/);
    expect(html).toMatch(/<label[^>]*for="ap-form-size-survey-size"/);

    const submit = (size: string) => post('/api/v1/forms/size-survey/submit', { size });
    expect((await submit('Huge')).status).toBe(400);
    expect((await submit('Large')).status).toBe(200);
  });
});
