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
import { resolveRoute } from '../../src/server/services/themes/route-resolver.js';

describe('resolveRoute', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-routes-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Themes',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    if (!install.ok) throw new Error(`install ${install.status} ${await install.text()}`);
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    if (!login.ok) throw new Error(`login ${login.status} ${await login.text()}`);
    const setCookies = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie() : [];
    cookie = (setCookies[0] ?? login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    if (!cookie) throw new Error('login returned no session cookie');

    const pageRes = await send('POST', '/api/v1/content/page', { title: 'About Us', slug: 'about-us', status: 'published' });
    if (!pageRes.ok) throw new Error(`page ${pageRes.status} ${await pageRes.text()}`);
    const termRes = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' });
    if (!termRes.ok) throw new Error(`term ${termRes.status} ${await termRes.text()}`);
    const termId = ((await termRes.json()) as { data: { term: { id: string } } }).data.term.id;
    const postRes = await send('POST', '/api/v1/content/post', {
      title: 'Launch Day',
      slug: 'launch-day',
      status: 'published',
      termIds: [termId],
    });
    if (!postRes.ok) throw new Error(`post ${postRes.status} ${await postRes.text()}`);

    const typeRes = await send('POST', '/api/v1/schema/post-types', {
      slug: 'products',
      singularName: 'Product',
      pluralName: 'Products',
      hasArchive: true,
    });
    const typeId = ((await typeRes.json()) as { data: { postType: { id: string } } }).data.postType.id;
    await send('POST', `/api/v1/schema/post-types/${typeId}/fields`, {
      fieldKey: 'price',
      fieldLabel: 'Price',
      fieldType: 'number',
    });
    await send('POST', '/api/v1/content/products', {
      title: 'Mug',
      slug: 'mug',
      status: 'published',
      customFields: { price: 12 },
    });
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('resolves home, pages, singles, archives, terms, search and 404', async () => {
    expect(await resolveRoute(new URL('http://x/'))).toMatchObject({ kind: 'index', status: 200 });
    expect(await resolveRoute(new URL('http://x/about-us'))).toMatchObject({
      kind: 'page',
      slugOrType: 'about-us',
      post: { slug: 'about-us' },
    });
    expect(await resolveRoute(new URL('http://x/post/launch-day'))).toMatchObject({ kind: 'single', slugOrType: 'post' });
    expect(await resolveRoute(new URL('http://x/products'))).toMatchObject({
      kind: 'archive',
      slugOrType: 'products',
      archive: { slug: 'products' },
    });
    expect(await resolveRoute(new URL('http://x/products/mug'))).toMatchObject({
      kind: 'single',
      slugOrType: 'products',
      post: { slug: 'mug' },
    });
    expect(await resolveRoute(new URL('http://x/category/news'))).toMatchObject({ kind: 'category', slugOrType: 'news' });
    expect(await resolveRoute(new URL('http://x/search?q=launch'))).toMatchObject({ kind: 'search', query: 'launch' });
    expect(await resolveRoute(new URL('http://x/nope'))).toMatchObject({ kind: '404', status: 404 });
  });
});
