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

// Task 199: starter legal texts are inserted as drafts only, never published
// by themselves, and inserting twice adds nothing twice.
describe('Legal starter texts: insert as drafts', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-legal-'));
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
      body: JSON.stringify({ siteTitle: 'Legal Test', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' }),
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

  const insert = (cookie: string | null = adminCookie) =>
    fetch(`${baseUrl}/api/v1/tools/legal-templates`, {
      method: 'POST',
      headers: cookie ? { Cookie: cookie } : {},
    });

  it('refuses without sign-in', async () => {
    expect((await insert(null)).status).toBe(401);
  });

  it('creates the three starter pages as drafts, not published', async () => {
    const res = await insert();
    expect(res.status).toBe(200);
    const body = await res.json();
    const added = body.data.added as Array<{ id: string; slug: string; status: string }>;
    expect(added.map((a) => a.slug).sort()).toEqual(['privacy-policy', 'returns-and-refunds', 'terms-of-use']);
    expect(added.every((a) => a.status === 'draft')).toBe(true);
    expect(body.data.skipped).toEqual([]);

    // A draft is not on the public site.
    expect((await fetch(`${baseUrl}/privacy-policy`)).status).toBe(404);

    // The draft itself carries the not-legal-advice warning and placeholders.
    const privacyId = added.find((a) => a.slug === 'privacy-policy')!.id;
    const got = await fetch(`${baseUrl}/api/v1/content/page/${privacyId}`, { headers: { Cookie: adminCookie } });
    const privacy = (await got.json()).data.post as { slug: string; status: string };
    expect(privacy?.status).toBe('draft');
    expect(JSON.stringify(privacy)).toContain('not legal advice');
    expect(JSON.stringify(privacy)).toContain('[SITE NAME]');
  });

  it('inserting again adds nothing and never overwrites', async () => {
    const res = await insert();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.added).toEqual([]);
    expect([...body.data.skipped].sort()).toEqual(['privacy-policy', 'returns-and-refunds', 'terms-of-use']);
  });
});
