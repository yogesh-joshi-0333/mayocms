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

type UserPage = { data: { items: { username: string }[]; total: number; page: number; perPage: number } };

describe('admin user list', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify(body) });
  const list = async (query = '') => ((await (await fetch(`${baseUrl}/api/v1/users${query}`, { headers: { Cookie: cookie } })).json()) as UserPage).data;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-users-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await post('/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' });
    cookie = ((await post('/api/v1/auth/login', { email: 'a@u.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    for (const username of ['ann', 'bob', 'cat_x', 'catax']) {
      const res = await post('/api/v1/users', { username, email: `${username}@u.test`, displayName: username.toUpperCase(), password: 'Password123', roleId: 'author' });
      expect(res.status).toBe(201);
    }
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('returns one page at a time with the total', async () => {
    const first = await list('?perPage=2');
    expect([first.items.length, first.total, first.page, first.perPage]).toEqual([2, 5, 1, 2]);
    const last = await list('?perPage=2&page=3');
    expect(last.items.length).toBe(1);
    expect((await list('?perPage=100000&page=-3')).perPage).toBe(200);
  });

  it('searches name, username and email, taking _ and % literally', async () => {
    expect((await list('?search=CAT_')).items.map((u) => u.username)).toEqual(['cat_x']);
    expect((await list('?search=bob%40u')).total).toBe(1);
    expect((await list('?search=%25')).total).toBe(0);
  });

  it('counts the users of each role', async () => {
    const res = await fetch(`${baseUrl}/api/v1/users/roles`, { headers: { Cookie: cookie } });
    const roles = ((await res.json()) as { data: { items: { id: string; userCount: number }[] } }).data.items;
    expect(roles.find((r) => r.id === 'author')!.userCount).toBe(4);
    expect(roles.find((r) => r.id === 'editor')!.userCount).toBe(0);
  });
});
