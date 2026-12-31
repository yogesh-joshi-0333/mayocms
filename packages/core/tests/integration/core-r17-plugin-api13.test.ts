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

type Json = { success: boolean; data?: Record<string, unknown>; error?: { code: string; details?: Array<{ path: string; message: string }> } };

describe('core r17 plugin/api13: customizer/design/downloads/cart strictness', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let admin = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(admin ? { Cookie: admin } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r17-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Live Title', tagline: 't', adminUsername: 'admin',
      adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    admin = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(admin).toBeTruthy();
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('customizer: empty/invalid draft refused with details, draft reads private, publish/discard refuse stray input', async () => {
    const empty = await send('PUT', '/api/v1/customizer/draft', {});
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as Json).error?.details?.length).toBeGreaterThan(0);

    const bad = await send('PUT', '/api/v1/customizer/draft', { primaryColor: 'red', siteTitle: '' });
    expect(bad.status).toBe(400);
    const paths = (((await bad.json()) as Json).error?.details ?? []).map((d) => d.path);
    expect(paths).toContain('primaryColor');
    expect(paths).toContain('siteTitle');

    expect((await send('PUT', '/api/v1/customizer/draft', { siteTitle: 'Draft R17' })).status).toBe(200);
    // Stray query must not silently save a different draft.
    expect((await send('PUT', '/api/v1/customizer/draft?bogus=1', { siteTitle: 'Sneaky' })).status).toBe(400);

    const read = await send('GET', '/api/v1/customizer/draft');
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toContain('private');
    expect(read.headers.get('cache-control')).toContain('no-store');
    expect(((await read.json()) as Json).data?.draft).toMatchObject({ siteTitle: 'Draft R17' });
    expect((await send('GET', '/api/v1/customizer/draft?bogus=1')).status).toBe(400);

    // Discard/publish with a body must refuse before acting; draft survives both.
    expect((await send('DELETE', '/api/v1/customizer/draft', { confirm: true })).status).toBe(400);
    expect((await send('POST', '/api/v1/customizer/publish', { siteTitle: 'Sneaky' })).status).toBe(400);
    const still = await send('GET', '/api/v1/customizer/draft');
    expect(((await still.json()) as Json).data?.draft).toMatchObject({ siteTitle: 'Draft R17' });

    expect((await send('POST', '/api/v1/customizer/publish')).status).toBe(200);
  });

  it('design templates: private ETag reads, strict query/body with details, admin updatedAt round-trip kept', async () => {
    const list = await send('GET', '/api/v1/design/templates');
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toContain('private');
    const etag = list.headers.get('etag');
    expect(etag).toBeTruthy();
    await list.json();
    expect((await send('GET', '/api/v1/design/templates', undefined, { 'If-None-Match': etag! })).status).toBe(304);
    expect((await send('GET', '/api/v1/design/templates?bogus=1')).status).toBe(400);

    const one = await send('GET', '/api/v1/design/templates/post');
    expect(one.headers.get('cache-control')).toContain('private');
    expect(one.headers.get('etag')).toBeTruthy();
    await one.json();
    expect((await send('GET', '/api/v1/design/templates/post?bogus=1')).status).toBe(400);

    const unknown = await send('PUT', '/api/v1/design/templates/post', { enabled: true, html: '<p>x</p>', css: '', project: null, publish: true });
    expect(unknown.status).toBe(400);
    expect((((await unknown.json()) as Json).error?.details ?? []).map((d) => d.path)).toContain('publish');

    const invalid = await send('PUT', '/api/v1/design/templates/post', { enabled: 'yes', html: 3, css: null });
    expect(invalid.status).toBe(400);
    const paths = (((await invalid.json()) as Json).error?.details ?? []).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['enabled', 'html', 'css']));

    expect((await send('PUT', '/api/v1/design/templates/post?bogus=1', { enabled: false, html: '', css: '', project: null })).status).toBe(400);

    // Nothing above saved.
    const after = (await (await send('GET', '/api/v1/design/templates/post')).json()) as Json;
    expect((after.data?.template as { enabled: boolean }).enabled).toBe(false);

    // Admin UI spreads the GET template (incl. updatedAt) back on toggle.
    const ok = await send('PUT', '/api/v1/design/templates/post', { enabled: true, html: '<p>hi</p>', css: '', project: null, updatedAt: '2026-12-31T00:00:00.000Z' });
    expect(ok.status).toBe(200);
  });

  it('design preview: strict query, repeated id refused, private no-store', async () => {
    const ok = await send('GET', '/api/v1/design/preview/post');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toContain('private');
    expect(ok.headers.get('cache-control')).toContain('no-store');
    await ok.json();
    expect((await send('GET', '/api/v1/design/preview/post?id=a&id=b')).status).toBe(400);
    expect((await send('GET', '/api/v1/design/preview/post?bogus=1')).status).toBe(400);
    expect((await send('GET', `/api/v1/design/preview/post?id=${'x'.repeat(200)}`)).status).toBe(400);
  });

  it('downloads: refused links answer private/no-store with nosniff and no-referrer', async () => {
    const res = await fetch(`${baseUrl}/api/v1/downloads/not-a-real-token`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toContain('private');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    await res.json();
  });

  it('page parts: cart strict query + private headers, parts assets nosniff', async () => {
    const cart = await fetch(`${baseUrl}/__mayo/cart?bogus=1`, { headers: { Cookie: admin } });
    expect(cart.status).toBe(400);
    expect(cart.headers.get('cache-control')).toContain('no-store');
    await cart.text();

    const plain = await fetch(`${baseUrl}/__mayo/cart`, { headers: { Cookie: admin } });
    expect(plain.status).toBe(404);
    expect(plain.headers.get('x-content-type-options')).toBe('nosniff');
    expect(plain.headers.get('vary') ?? '').toContain('Cookie');
    await plain.text();

    const css = await fetch(`${baseUrl}/__mayo/parts.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get('x-content-type-options')).toBe('nosniff');
    await css.text();
  });
});
