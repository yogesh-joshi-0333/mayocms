import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { WP_SUPPORTED_ROUTES, WP_UNSUPPORTED_ROUTES } from '../../src/server/routes/wp-compat.js';

// Task 144 (API-WP-001): one matrix of the WordPress-compatible surface. Every supported route is in
// the discovery index and answers as itself (never the 501 / no-route envelopes); every known but
// unsupported WordPress route answers a 501 envelope; unknown addresses keep the WordPress 404.
describe('WordPress compatibility matrix', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-wp-matrix-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'W', adminUsername: 'owner', adminEmail: 'owner@w.test', adminPassword: 'Password123' }),
    });
    resetLoginRateLimits();
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner', password: 'Password123' }),
    });
    expect(login.status).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const call = async (method: string, path: string) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify({}),
    });
    const body = (await res.json().catch(() => ({}))) as { code?: string; data?: { status?: number } };
    return { status: res.status, body };
  };
  const concrete = (pattern: string) =>
    pattern.replace(':id', '999999').replace(':uuid', '00000000-0000-4000-8000-000000000000').replace(':slug', 'nope');

  it('the matrix document lists every route in the code matrix', () => {
    const doc = readFileSync(resolve(import.meta.dirname, '../../../../docs/reference/wp-compat-matrix.md'), 'utf8');
    for (const route of [...WP_SUPPORTED_ROUTES, ...WP_UNSUPPORTED_ROUTES]) {
      expect(doc, `${route.method} ${route.path}`).toContain(`| ${route.method} | \`${route.path}\` |`);
    }
  });

  it('discovery lists every supported route with its methods', async () => {
    const res = await fetch(`${baseUrl}/wp-json`);
    expect(res.status).toBe(200);
    const index = (await res.json()) as { routes: Record<string, { namespace: string; methods: string[] }> };
    for (const route of WP_SUPPORTED_ROUTES.filter((r) => r.path !== '/wp-json')) {
      // Comment/menu ids are Mayo UUIDs; other :id values are WordPress integers.
      const wordId = /\/(comments|menus|menu-items)\/:id$/.test(route.path);
      const key = route.path.replace('/wp-json', '')
        .replace(':id', wordId ? '(?P<id>[\\w-]+)' : '(?P<id>[\\d]+)')
        .replace(':uuid', '(?P<uuid>[\\w-]+)')
        .replace(':slug', '(?P<slug>[\\w-]+)');
      expect(index.routes[key]?.methods, key).toContain(route.method);
    }
  });

  it('every supported route answers as itself, never 501 or no-route', async () => {
    for (const route of WP_SUPPORTED_ROUTES) {
      const { status, body } = await call(route.method, concrete(route.path));
      expect(status, `${route.method} ${route.path}`).not.toBe(501);
      expect(body.code, `${route.method} ${route.path}`).not.toBe('rest_no_route');
      expect(body.code, `${route.method} ${route.path}`).not.toBe('mayo_not_implemented');
    }
  });

  it('every known unsupported WordPress route answers a 501 envelope', async () => {
    for (const route of WP_UNSUPPORTED_ROUTES) {
      const { status, body } = await call(route.method, concrete(route.path));
      expect(status, `${route.method} ${route.path}`).toBe(501);
      expect(body.code, `${route.method} ${route.path}`).toBe('mayo_not_implemented');
      expect(body.data?.status, `${route.method} ${route.path}`).toBe(501);
    }
  });

  it('unknown addresses keep the WordPress 404 no-route envelope', async () => {
    const { status, body } = await call('GET', '/wp-json/wp/v2/definitely-not-a-route');
    expect(status).toBe(404);
    expect(body.code).toBe('rest_no_route');
  });
});
