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
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Account: every person sees their own recent sign-ins and failed attempts, and nobody else's.
describe('login history of the signed-in person', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, cookie = '') =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/120.0', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (email: string, password: string) => {
    const res = await send('POST', '/api/v1/auth/login', { email, password });
    return { status: res.status, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-loginhist-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    resetLoginRateLimits();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'H', adminUsername: 'owner', adminEmail: 'owner@hist.test', adminPassword: 'Password123' });
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('needs a sign-in', async () => {
    expect((await send('GET', '/api/v1/auth/login-history')).status).toBe(401);
  });

  it('shows own sign-ins and failed attempts, newest first, with a shortened address and the device', async () => {
    expect((await login('owner@hist.test', 'wrong-password')).status).toBeGreaterThanOrEqual(400);
    const ok = await login('owner@hist.test', 'Password123');
    expect(ok.status).toBe(200);
    const res = await send('GET', '/api/v1/auth/login-history', undefined, ok.cookie);
    expect(res.status).toBe(200);
    const items = (await res.json()).data as Array<{ at: string; ok: boolean; ip: string | null; device: string | null }>;
    expect(items.map((i) => i.ok)).toEqual([true, false]);
    for (const i of items) {
      expect(i.ip).toMatch(/\.x$|…$/);
      expect(i.device).toContain('Firefox');
    }
  });

  it('does not show another person\'s attempts', async () => {
    const owner = await login('owner@hist.test', 'Password123');
    const made = await send('POST', '/api/v1/users', { username: 'bob', email: 'bob@hist.test', displayName: 'Bob', password: 'Password123!', roleId: 'author' }, owner.cookie);
    expect(made.status).toBe(201);
    await login('bob@hist.test', 'nope-nope');
    const bob = await login('bob@hist.test', 'Password123!');
    const bobItems = (await (await send('GET', '/api/v1/auth/login-history', undefined, bob.cookie)).json()).data as Array<{ ok: boolean }>;
    expect(bobItems.map((i) => i.ok)).toEqual([true, false]);
    const ownerItems = (await (await send('GET', '/api/v1/auth/login-history', undefined, owner.cookie)).json()).data as Array<{ ok: boolean }>;
    expect(ownerItems.length).toBeGreaterThanOrEqual(3);
    expect(ownerItems.filter((i) => i.ok).length).toBe(ownerItems.length - 1);
  });
});
