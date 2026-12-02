import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { publishDueScheduledPosts } from '../../src/server/services/content/scheduler.js';
import { enqueueJob, processNextJob, registerJobHandler } from '../../src/server/services/jobs/job-queue.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

const runMysqlSmoke = process.env.DATABASE_CLIENT === 'mysql' && Boolean(process.env.DATABASE_URL);

describe.skipIf(!runMysqlSmoke)('MySQL / MariaDB end-to-end smoke suite (F11)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prevSite = process.env.MAYO_SITE_DIR;
  const prevFlag = process.env.MAYO_EXPERIMENTAL_MYSQL;

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-mysql-smoke-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.MAYO_EXPERIMENTAL_MYSQL = '1';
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
    if (prevFlag === undefined) delete process.env.MAYO_EXPERIMENTAL_MYSQL;
    else process.env.MAYO_EXPERIMENTAL_MYSQL = prevFlag;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('tests connection, installs on MySQL, logs in, creates posts, searches via FULLTEXT, and renders /', async () => {
    const dbUrl = process.env.DATABASE_URL!;
    const testDb = await post('/api/v1/setup/test-db', {
      databaseType: 'mysql',
      databaseUrl: dbUrl,
    });
    expect(testDb.status).toBe(200);

    const install = await post('/api/v1/setup/install', {
      siteTitle: 'Mayo MySQL',
      tagline: 'MySQL Smoke',
      adminUsername: 'myadmin',
      adminEmail: 'myadmin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'mysql',
      databaseUrl: dbUrl,
      branding: { brandName: 'Mayo My', primaryColor: '#2563eb' },
    });
    expect(install.status, await install.clone().text()).toBe(200);

    const login = await post('/api/v1/auth/login', {
      email: 'myadmin',
      password: 'SuperSecret123!',
    });
    expect(login.status, await login.clone().text()).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie.length).toBeGreaterThan(0);

    const createPost = await post('/api/v1/content/post', {
      title: 'Dolphin Launch Post',
      slug: 'dolphin-launch',
      excerpt: 'Running Mayo on MySQL — ünïcödé ✓',
      status: 'published',
    });
    expect(createPost.status, await createPost.clone().text()).toBe(201);
    const hidden = await post('/api/v1/content/post', {
      title: 'Dolphin Members Secret',
      slug: 'dolphin-members',
      status: 'published',
      visibility: 'members',
    });
    expect(hidden.status, await hidden.clone().text()).toBe(201);

    const searchRes = await fetch(`${baseUrl}/api/v1/search?q=Dolphin`);
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { data?: { items?: Array<{ slug: string }> } };
    const slugs = searchJson.data?.items?.map((i) => i.slug) ?? [];
    expect(slugs).toContain('dolphin-launch');
    expect(slugs).not.toContain('dolphin-members'); // members-only posts never show up in public search

    // utf8mb4 round trip (accents, emoji-range symbols).
    const created = (await createPost.json()) as { data: { post: { id: string } } };
    const getRes = await fetch(`${baseUrl}/api/v1/content/post/${created.data.post.id}`, { headers: { Cookie: cookie } });
    expect(getRes.status).toBe(200);
    expect(await getRes.text()).toContain('ünïcödé ✓');

    const homeRes = await fetch(`${baseUrl}/`);
    expect(homeRes.status).toBe(200);
    expect(await homeRes.text()).toContain('Mayo MySQL');

    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    expect(healthRes.status).toBe(200);
  });

  it('creates and serves redirects, and round-trips a WXR export on MySQL', async () => {
    const redirect = await post('/api/v1/redirects', { fromPath: '/my-old', toUrl: '/my-new', statusCode: 301 });
    expect(redirect.status, await redirect.clone().text()).toBe(201);
    const hit = await fetch(`${baseUrl}/my-old`, { redirect: 'manual' });
    expect(hit.status).toBe(301);
    expect(hit.headers.get('location')).toBe('/my-new');

    const members = await post('/api/v1/content/post', {
      title: 'My Members Post',
      slug: 'my-members',
      status: 'published',
      visibility: 'members',
    });
    expect(members.status, await members.clone().text()).toBe(201);

    const exportRes = await fetch(`${baseUrl}/api/v1/tools/export?format=wxr`, { headers: { Cookie: cookie } });
    expect(exportRes.status, await exportRes.clone().text()).toBe(200);
    const xml = await exportRes.text();
    expect(xml).toContain('My Members Post');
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

  it('claims background jobs and publishes scheduled posts without RETURNING', async () => {
    const scheduled = await post('/api/v1/content/post', {
      title: 'Walrus Scheduled Post',
      slug: 'walrus-scheduled',
      status: 'scheduled',
      publishedAt: '2099-01-01T00:00:00.000Z',
    });
    expect(scheduled.status, await scheduled.clone().text()).toBe(201);
    const { db } = getDatabase();
    expect(await publishDueScheduledPosts(db, '2099-01-02T00:00:00.000Z')).toBeGreaterThanOrEqual(1);
    expect(await publishDueScheduledPosts(db, '2099-01-02T00:00:00.000Z')).toBe(0); // already published
    const searchJson = (await (await fetch(`${baseUrl}/api/v1/search?q=Walrus`)).json()) as { data: { items: Array<{ slug: string }> } };
    expect(searchJson.data.items.map((i) => i.slug)).toContain('walrus-scheduled');

    const seen: unknown[] = [];
    registerJobHandler('mysql-smoke', (payload) => {
      seen.push(payload);
    });
    await enqueueJob(db, { type: 'mysql-smoke', payload: { n: 1 }, runAt: '2000-01-01T00:00:00.000Z' });
    let claimed = await processNextJob(db, '2000-01-02T00:00:00.000Z');
    while (claimed && claimed.type !== 'mysql-smoke') claimed = await processNextJob(db, '2000-01-02T00:00:00.000Z');
    expect(claimed?.status).toBe('completed');
    expect(seen).toEqual([{ n: 1 }]);
  });
});
