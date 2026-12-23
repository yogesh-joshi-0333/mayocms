import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Scan B17: a front end on an origin listed in CORS_ORIGIN (say https://app.example for https://cms.example) sends
// `Sec-Fetch-Site: same-site` or `cross-site`. The CSRF guard refused every such request before it looked at the
// allowlist, so a signed-in user of that front end could read but never save.
describe('origins in CORS_ORIGIN can save when signed in', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const ALLOWED = 'https://app.example';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, cors: process.env.CORS_ORIGIN };

  const createPost = (headers: Record<string, string>) =>
    fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers },
      body: JSON.stringify({ title: 'From the front end', status: 'draft', contentBlocks: [] }),
    });

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-cors-csrf-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    process.env.CORS_ORIGIN = `${ALLOWED}, https://other.example`;
    loadEnvConfig(true);
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'C', adminUsername: 'owner', adminEmail: 'owner@c.test', adminPassword: 'Password123' }),
    });
    resetLoginRateLimits();
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner', password: 'Password123' }),
    });
    expect(login.status).toBe(200);
    cookie = (login.headers.getSetCookie() ?? []).map((c) => c.split(';')[0]).join('; ');
    expect(cookie).not.toBe('');
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['CORS_ORIGIN', prev.cors]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('accepts a signed-in save from an allowed origin that the browser marks same-site or cross-site', async () => {
    for (const fetchSite of ['same-site', 'cross-site']) {
      const res = await createPost({ Origin: ALLOWED, 'Sec-Fetch-Site': fetchSite });
      expect(res.status, `Sec-Fetch-Site: ${fetchSite}`).toBe(201);
    }
  });

  it('still refuses origins that are not listed, look alike, or hide behind a missing Origin', async () => {
    for (const origin of ['https://evil.example', 'http://app.example', 'https://app.example:8443', 'https://app.example.evil.test', 'null']) {
      expect((await createPost({ Origin: origin, 'Sec-Fetch-Site': 'cross-site' })).status, origin).toBe(403);
    }
    expect((await createPost({ 'Sec-Fetch-Site': 'cross-site' })).status, 'no Origin').toBe(403);
    expect((await createPost({ Referer: `${ALLOWED}/page`, 'Sec-Fetch-Site': 'cross-site' })).status, 'Referer only').toBe(403);
  });

  it('keeps login CSRF protection for unlisted origins and allows the listed one', async () => {
    const login = (headers: Record<string, string>) =>
      fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ email: 'owner', password: 'Password123' }),
      });
    expect((await login({ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await login({ Origin: ALLOWED, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(200);
  });
});
