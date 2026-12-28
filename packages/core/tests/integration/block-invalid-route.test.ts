import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('invalid blocks answer 422 BLOCK_INVALID with a path', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, cookie = adminCookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-blockinvalid-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Blocks Site',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      '',
    );
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, '');
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('create and update both name the offending attribute path', async () => {
    const badBlocks = [
      { type: 'paragraph', content: [{ type: 'text', text: 'ok' }] },
      { type: 'button', attrs: { label: 'X', url: 'javascript:alert(1)' } },
    ];
    const created = await send('POST', '/api/v1/content/post', { title: 'Bad', contentBlocks: badBlocks });
    expect(created.status).toBe(422);
    const createdBody = (await created.json()) as { error: { code: string; path: string; httpStatus: number } };
    expect(createdBody.error).toMatchObject({ code: 'BLOCK_INVALID', path: 'blocks[1].attrs.url', httpStatus: 422 });

    const ok = await send('POST', '/api/v1/content/post', {
      title: 'Good',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok' }] }],
    });
    expect(ok.status).toBe(201);
    const post = ((await ok.json()) as { data: { post: { id: string } } }).data.post;

    const updated = await send('PATCH', `/api/v1/content/post/${post.id}`, { contentBlocks: [{ type: 'futureBlock' }] });
    expect(updated.status).toBe(422);
    const updatedBody = (await updated.json()) as { error: { code: string; path: string } };
    expect(updatedBody.error).toMatchObject({ code: 'BLOCK_INVALID', path: 'blocks[0]' });
  });
});
