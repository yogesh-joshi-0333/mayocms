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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';

describe('partial post updates keep the fields they leave out', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const outbox: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-patch-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      outbox.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Patch',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    setMailTransport(null);
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('PATCH with only a title leaves status, content, language and sticky untouched', async () => {
    await send('PUT', '/api/v1/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'hi'] });
    const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep me' }] }];
    const created = (await (await send('POST', '/api/v1/content/post', {
      title: 'Original',
      slug: 'keep-fields',
      status: 'published',
      isSticky: true,
      locale: 'hi',
      contentBlocks: blocks,
    })).json()) as { data: { post: { id: string } } };
    const id = created.data.post.id;

    expect((await send('PATCH', `/api/v1/content/post/${id}`, { title: 'Renamed' })).status).toBe(200);

    const after = ((await (await send('GET', `/api/v1/content/post/${id}`)).json()) as { data: { post: Record<string, unknown> } }).data.post;
    expect(after).toMatchObject({ title: 'Renamed', status: 'published', isSticky: true });
    expect(after.contentBlocks).toEqual(blocks);
    // Still Hindi: only the /hi/ address serves it.
    expect((await fetch(`${baseUrl}/hi/keep-fields`)).status).toBe(200);
  });

  it('a new post still gets the usual defaults', async () => {
    const created = (await (await send('POST', '/api/v1/content/post', { title: 'Defaults' })).json()) as {
      data: { post: Record<string, unknown> };
    };
    expect(created.data.post).toMatchObject({ status: 'draft', isSticky: false });
  });
});
