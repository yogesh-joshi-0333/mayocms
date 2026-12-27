import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('post listing without the full text (summary=1)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email: who, password: 'SuperSecret123!' });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }];
  const create = async (who: string, title: string, status = 'draft') => {
    const res = await send(who, 'POST', '/api/v1/content/post', { title, status, contentBlocks: blocks });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };
  type Bulk = { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> } };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-sum-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Bulk', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
    await login('owner');
    await send('owner', 'POST', '/api/v1/users', { username: 'writer', email: 'writer@h.test', displayName: 'W', password: 'SuperSecret123!', roleId: 'contributor' });
    await login('writer');
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('summary=1 leaves out the text blocks; the default keeps them', async () => {
    await create('owner', 'Long one', 'published');
    const full = (await (await send('owner', 'GET', '/api/v1/content/post?status=published')).json()) as { data: { items: Array<{ title: string; contentBlocks: unknown[] }> } };
    expect(full.data.items.find((i) => i.title === 'Long one')?.contentBlocks.length).toBe(1);
    const sum = (await (await send('owner', 'GET', '/api/v1/content/post?status=published&summary=1')).json()) as { data: { items: Array<{ title: string; excerpt: unknown; contentBlocks: unknown[] }>; pagination: { total: number } } };
    const row = sum.data.items.find((i) => i.title === 'Long one');
    expect(row).toBeTruthy();
    expect(row?.contentBlocks).toEqual([]);
    expect(sum.data.pagination.total).toBe(full.data.items.length);
  });
});
