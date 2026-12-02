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

const runPgSmoke = process.env.DATABASE_CLIENT === 'postgres' && Boolean(process.env.DATABASE_URL);

describe.skipIf(!runPgSmoke)('PostgreSQL end-to-end smoke suite (P5)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prevSite = process.env.MAYO_SITE_DIR;

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-pg-smoke-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'error' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prevSite === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevSite;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('tests connection, installs on PostgreSQL, logs in, creates post, searches via tsvector, and renders /', async () => {
    const dbUrl = process.env.DATABASE_URL!;
    const testDb = await post('/api/v1/setup/test-db', {
      databaseType: 'postgres',
      databaseUrl: dbUrl,
    });
    expect(testDb.status).toBe(200);

    const install = await post('/api/v1/setup/install', {
      siteTitle: 'Mayo Postgres',
      tagline: 'PG Smoke',
      adminUsername: 'pgadmin',
      adminEmail: 'pgadmin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'postgres',
      databaseUrl: dbUrl,
      branding: { brandName: 'Mayo PG', primaryColor: '#2563eb' },
    });
    expect(install.status, await install.clone().text()).toBe(200);

    const login = await post('/api/v1/auth/login', {
      email: 'pgadmin',
      password: 'SuperSecret123!',
    });
    expect(login.status, await login.clone().text()).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie.length).toBeGreaterThan(0);

    const createPost = await post('/api/v1/content/post', {
      title: 'Postgres Launch Post',
      slug: 'postgres-launch',
      excerpt: 'Running Mayo on PostgreSQL',
      status: 'published',
    });
    expect(createPost.status, await createPost.clone().text()).toBe(201);

    const searchRes = await fetch(`${baseUrl}/api/v1/search?q=Postgres`);
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { data?: { items?: Array<{ slug: string }> } };
    expect(searchJson.data?.items?.some((i) => i.slug === 'postgres-launch')).toBe(true);

    const homeRes = await fetch(`${baseUrl}/`);
    expect(homeRes.status).toBe(200);
    expect(await homeRes.text()).toContain('Mayo Postgres');

    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    expect(healthRes.status).toBe(200);
  });

  it('creates and serves redirects, and round-trips a WXR export on PostgreSQL', async () => {
    const redirect = await post('/api/v1/redirects', { fromPath: '/pg-old', toUrl: '/pg-new', statusCode: 301 });
    expect(redirect.status, await redirect.clone().text()).toBe(201);
    const hit = await fetch(`${baseUrl}/pg-old`, { redirect: 'manual' });
    expect(hit.status).toBe(301);
    expect(hit.headers.get('location')).toBe('/pg-new');

    const members = await post('/api/v1/content/post', {
      title: 'PG Members Post',
      slug: 'pg-members',
      status: 'published',
      visibility: 'members',
    });
    expect(members.status, await members.clone().text()).toBe(201);

    const exportRes = await fetch(`${baseUrl}/api/v1/tools/export?format=wxr`, { headers: { Cookie: cookie } });
    expect(exportRes.status, await exportRes.clone().text()).toBe(200);
    const xml = await exportRes.text();
    expect(xml).toContain('PG Members Post');
    expect(xml).toContain('_mayo_visibility');

    const form = new FormData();
    form.append('file', new Blob([xml], { type: 'application/xml' }), 'export.xml');
    const importRes = await fetch(`${baseUrl}/api/v1/tools/import`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
    expect(importRes.status, await importRes.clone().text()).toBe(200);
    const report = ((await importRes.json()) as { data: { importedPosts: number; errors: unknown[] } }).data;
    expect(report.errors).toEqual([]);
    expect(report.importedPosts).toBeGreaterThan(0);
  });
});
