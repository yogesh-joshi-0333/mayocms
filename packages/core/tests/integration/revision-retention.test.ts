import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { MAX_REVISIONS_PER_POST } from '../../src/server/services/content/revision-service.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Post revisions are kept to a fixed number', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-revs-'));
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

  it('keeps only the newest revisions of a much-edited post', async () => {
    const headers = { 'Content-Type': 'application/json', Cookie: adminCookie };
    const createRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Edited often', status: 'published', contentBlocks: [] }),
    });
    const postId = ((await createRes.json()) as { data: { post: { id: string } } }).data.post.id;

    const edits = MAX_REVISIONS_PER_POST + 5;
    for (let i = 1; i <= edits; i++) {
      const res = await fetch(`${baseUrl}/api/v1/content/post/${postId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ title: `Edit ${i}` }),
      });
      expect(res.status).toBe(200);
    }

    const list = (await (await fetch(`${baseUrl}/api/v1/content/post/${postId}/revisions`, { headers })).json()) as {
      data: { items: Array<{ title: string }> };
    };
    expect(list.data.items).toHaveLength(MAX_REVISIONS_PER_POST);
    // The newest revision is the state just before the last edit; the oldest ones are gone.
    expect(list.data.items[0]!.title).toBe(`Edit ${edits - 1}`);
    expect(list.data.items.some((r) => r.title === 'Edited often')).toBe(false);

    const paged = (await (await fetch(`${baseUrl}/api/v1/content/post/${postId}/revisions?limit=2&page=2`, { headers })).json()) as {
      data: { items: Array<{ title: string }> };
      meta: { pagination: { total: number; page: number; limit: number; totalPages: number } };
    };
    expect(paged.data.items).toHaveLength(2);
    expect(paged.data.items[0]!.title).toBe(list.data.items[2]!.title);
    expect(paged.meta.pagination).toEqual({
      total: MAX_REVISIONS_PER_POST,
      page: 2,
      limit: 2,
      totalPages: Math.ceil(MAX_REVISIONS_PER_POST / 2),
    });
    const capped = (await (await fetch(`${baseUrl}/api/v1/content/post/${postId}/revisions?limit=9999`, { headers })).json()) as {
      meta: { pagination: { limit: number } };
    };
    expect(capped.meta.pagination.limit).toBe(500);
  });
});
