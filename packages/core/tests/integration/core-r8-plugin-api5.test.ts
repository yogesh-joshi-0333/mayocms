import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { clearPluginApi, registerPluginApi } from '../../src/server/services/plugins/plugin-openapi.js';

describe('r8 declared plugin routes in the served OpenAPI description', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r8-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${base}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ siteTitle: 'R8', adminUsername: 'admin', adminEmail: 'a@r8.test', adminPassword: 'Password123' }),
    });
  }, 120_000);
  afterAll(async () => {
    clearPluginApi('demo-shop');
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('publishes while active, answers 304, and disappears on clear', async () => {
    registerPluginApi({
      slug: 'demo-shop',
      name: 'Demo',
      version: '1.0.0',
      api: { routes: [{ method: 'GET', path: '/items/:id', summary: 'One item', access: 'public' }] },
    });
    const res = await fetch(`${base}/api/v1/openapi.json`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { paths: Record<string, Record<string, { 'x-plugin'?: string }>> };
    expect(doc.paths['/api/v1/demo-shop/items/{id}']!.get!['x-plugin']).toBe('demo-shop');
    const etag = res.headers.get('etag');
    expect(etag).toBeTruthy();
    const again = await fetch(`${base}/api/v1/openapi.json`, { headers: { 'If-None-Match': etag as string } });
    expect(again.status).toBe(304);

    const own = await fetch(`${base}/api/v1/plugins/demo-shop/openapi.json`);
    expect(own.status).toBe(200);
    expect(((await own.json()) as { info: { title: string } }).info.title).toBe('Demo API');
    expect((await fetch(`${base}/api/v1/plugins/nope/openapi.json`)).status).toBe(404);

    clearPluginApi('demo-shop');
    const after = (await (await fetch(`${base}/api/v1/openapi.json`)).json()) as { paths: Record<string, unknown> };
    expect(after.paths['/api/v1/demo-shop/items/{id}']).toBeUndefined();
    expect((await fetch(`${base}/api/v1/plugins/demo-shop/openapi.json`)).status).toBe(404);
  });
});
