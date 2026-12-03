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

const FIELD_SECRET = 'LOCKED_FIELD_VALUE_314';

describe('custom fields of members-only posts stay hidden from visitors', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let postId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-members-fields-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Fields',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const pt = (await (await send('GET', '/api/v1/schema/post-types')).json()) as {
      data: { items: Array<{ id: string; slug: string }> };
    };
    const postTypeId = pt.data.items.find((t) => t.slug === 'post')!.id;
    expect(
      (await send('POST', `/api/v1/schema/post-types/${postTypeId}/fields`, { fieldKey: 'code', fieldLabel: 'Code', fieldType: 'text' })).status
    ).toBe(201);
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Locked Fields',
      slug: 'locked-fields',
      status: 'published',
      visibility: 'members',
      excerpt: 'Field teaser.',
      customFields: { code: FIELD_SECRET },
    });
    expect(created.status).toBe(201);
    postId = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;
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

  it('REST list and get return {} custom fields to anonymous callers, the real ones to signed-in users', async () => {
    const list = (await (await send('GET', '/api/v1/content/post', undefined, false)).json()) as {
      data: { items: Array<{ id: string; customFields: Record<string, unknown> }> };
    };
    expect(list.data.items.find((i) => i.id === postId)?.customFields).toEqual({});
    const one = (await (await send('GET', `/api/v1/content/post/${postId}`, undefined, false)).json()) as {
      data: { post: { customFields: Record<string, unknown> } };
    };
    expect(one.data.post.customFields).toEqual({});

    const signedIn = (await (await send('GET', `/api/v1/content/post/${postId}`)).json()) as {
      data: { post: { customFields: Record<string, unknown> } };
    };
    expect(signedIn.data.post.customFields).toEqual({ code: FIELD_SECRET });
  });

  it('the public page hides the details block when locked', async () => {
    const html = await (await fetch(`${baseUrl}/post/locked-fields`)).text();
    expect(html).toContain('Sign in to read');
    expect(html).not.toContain(FIELD_SECRET);
    expect(html).not.toContain('Details');
    const member = await (await fetch(`${baseUrl}/post/locked-fields`, { headers: { Cookie: cookie } })).text();
    expect(member).toContain(FIELD_SECRET);
  });
});
