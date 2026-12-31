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

// Task 144 (API-CORS-001): CORS_ORIGIN is the credentialed admin profile; CORS_PUBLIC_ORIGIN is a
// read-only, non-credentialed public profile. A public origin must never gain write access or a
// CSRF exemption.
describe('CORS public and admin profiles', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const ADMIN = 'https://app.example';
  const PUBLIC = 'https://reader.example';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, cors: process.env.CORS_ORIGIN, pub: process.env.CORS_PUBLIC_ORIGIN, nodeEnv: process.env.NODE_ENV };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-cors-profiles-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    process.env.CORS_ORIGIN = ADMIN;
    delete process.env.CORS_PUBLIC_ORIGIN;
    process.env.NODE_ENV = 'production';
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
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    // The public profile is set in Settings (an env value would lock the field).
    const saved = await fetch(`${baseUrl}/api/v1/settings/server/security`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ values: { CORS_PUBLIC_ORIGIN: PUBLIC } }),
    });
    expect(saved.status).toBe(200);
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['CORS_ORIGIN', prev.cors], ['CORS_PUBLIC_ORIGIN', prev.pub], ['NODE_ENV', prev.nodeEnv]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const preflight = (origin: string, method: string) =>
    fetch(`${baseUrl}/wp-json/wp/v2/posts`, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'content-type' },
    });

  it('public origin may read without credentials, and gets no write preflight', async () => {
    const read = await fetch(`${baseUrl}/wp-json/wp/v2/posts`, { headers: { Origin: PUBLIC } });
    expect(read.status).toBe(200);
    expect(read.headers.get('access-control-allow-origin')).toBe(PUBLIC);
    expect(read.headers.get('access-control-allow-credentials')).toBeNull();

    const readPreflight = await preflight(PUBLIC, 'GET');
    expect(readPreflight.headers.get('access-control-allow-origin')).toBe(PUBLIC);
    expect(readPreflight.headers.get('access-control-allow-credentials')).toBeNull();

    const writePreflight = await preflight(PUBLIC, 'POST');
    expect(writePreflight.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('admin origin keeps credentialed reads and writes', async () => {
    const writePreflight = await preflight(ADMIN, 'POST');
    expect(writePreflight.headers.get('access-control-allow-origin')).toBe(ADMIN);
    expect(writePreflight.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('a public origin gains no CSRF exemption for a signed-in save', async () => {
    const res = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: PUBLIC, 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ title: 'From a reader site', status: 'draft', contentBlocks: [] }),
    });
    expect(res.status).toBe(403);
  });

  it('settings validate both profiles and refuse wildcards', async () => {
    const save = (values: Record<string, string>) =>
      fetch(`${baseUrl}/api/v1/settings/server/security`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ values }),
      });
    expect((await save({ CORS_PUBLIC_ORIGIN: '*' })).status).toBe(422);
    expect((await save({ CORS_PUBLIC_ORIGIN: 'https://reader.example/path' })).status).toBe(422);
  });
});
