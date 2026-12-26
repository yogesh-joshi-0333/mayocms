import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publishDueScheduledPosts } from '../../src/server/services/content/scheduler.js';

describe('post end date (expiry)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const db = () => getDatabase(process.env.DATABASE_PATH).db;
  let cookie = '';

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-expiry-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Jobs',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
      }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  const H = () => ({ 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie });
  const create = async (slug: string) => {
    const res = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST', headers: H(), body: JSON.stringify({ title: slug, slug, status: 'published' }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };
  const statusOf = async (id: string) => {
    const res = await fetch(`${baseUrl}/api/v1/content/post/${id}`, { headers: { Cookie: cookie } });
    return ((await res.json()) as { data: { post: { status: string } } }).data.post.status;
  };
  const setExpiry = (id: string, body: unknown) =>
    fetch(`${baseUrl}/api/v1/content/post/${id}/expiry`, { method: 'PUT', headers: H(), body: JSON.stringify(body) });

  it('keeps the post live until the end date, then makes it draft; catches up after downtime', async () => {
    const id = await create('ends-soon');
    const at = new Date(Date.now() + 3_600_000);
    expect((await setExpiry(id, { at: at.toISOString() })).status).toBe(200);
    await publishDueScheduledPosts(db(), new Date(at.getTime() - 1000).toISOString());
    expect(await statusOf(id)).toBe('published');
    // The server was off for a day: the first tick afterwards still applies it.
    await publishDueScheduledPosts(db(), new Date(at.getTime() + 86_400_000).toISOString());
    expect(await statusOf(id)).toBe('draft');
    const get = await fetch(`${baseUrl}/api/v1/content/post/${id}/expiry`, { headers: { Cookie: cookie } });
    expect(((await get.json()) as { data: { expiry: unknown } }).data.expiry).toBeNull();
  });

  it('can archive instead, can be cancelled, and rejects a bad date', async () => {
    const a = await create('to-archive');
    const b = await create('cancelled');
    const at = new Date(Date.now() + 60_000).toISOString();
    expect((await setExpiry(a, { at, action: 'archived' })).status).toBe(200);
    expect((await setExpiry(b, { at })).status).toBe(200);
    const del = await fetch(`${baseUrl}/api/v1/content/post/${b}/expiry`, { method: 'DELETE', headers: H() });
    expect(((await del.json()) as { data: { expiry: unknown } }).data.expiry).toBeNull();
    expect((await setExpiry(a, { at: 'tomorrow' })).status).toBe(400);
    await publishDueScheduledPosts(db(), new Date(Date.now() + 120_000).toISOString());
    expect(await statusOf(a)).toBe('archived');
    expect(await statusOf(b)).toBe('published');
  });
});
