import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Security follow-up F2 (login CSRF): another site must not be able to make a visitor's browser sign in to an
// account of the attacker's choosing, or start other account changes, by submitting a form to these endpoints.
describe('sign-in and account endpoints refuse cross-site requests, even without a session', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const post = (path: string, headers: Record<string, string>, body: unknown = { email: 'owner', password: 'Password123' }) =>
    fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-auth-csrf-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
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
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const paths = ['/api/v1/auth/login', '/api/v1/auth/login/totp', '/api/v1/auth/register', '/api/v1/auth/password-reset/request', '/api/v1/auth/password-reset/confirm'];

  it('blocks a request that comes from another site', async () => {
    for (const path of paths) {
      expect((await post(path, { Origin: 'https://evil.example' })).status, `${path} with a foreign Origin`).toBe(403);
      expect((await post(path, { 'Sec-Fetch-Site': 'cross-site' })).status, `${path} with Sec-Fetch-Site: cross-site`).toBe(403);
      expect((await post(path, { Origin: 'null' })).status, `${path} with Origin: null`).toBe(403);
    }
  });

  it('lets the site itself and non-browser clients through', async () => {
    expect((await post('/api/v1/auth/login', { Origin: baseUrl })).status).toBe(200);
    expect((await post('/api/v1/auth/login', { 'Sec-Fetch-Site': 'same-origin', Origin: baseUrl })).status).toBe(200);
    expect((await post('/api/v1/auth/login', {})).status, 'no Origin at all (curl, apps)').toBe(200);
  });

  it('answers an unknown API address in JSON, not with an HTML page', async () => {
    const own = await fetch(`${baseUrl}/api/v1/nope`);
    expect(own.status).toBe(404);
    expect(await own.json()).toMatchObject({ success: false, error: { code: 'NOT_FOUND', httpStatus: 404 } });
    const wp = await fetch(`${baseUrl}/wp-json/wp/v2/nope`);
    expect(wp.status).toBe(404);
    expect(await wp.json()).toMatchObject({ code: 'rest_no_route', data: { status: 404 } });
  });

  it('does not widen the check to public reads', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(401); // refused for lack of a session, not for its origin
  });
});
