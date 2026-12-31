import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import {
  clearPluginHealth,
  readPluginHealth,
  recordPluginHealthFailure,
} from '../../src/server/services/plugins/plugin-health.js';

// Round 6 plugin/API/DB leftovers: plugin_health table (134), diagnostics
// reset, redirects + no-code route single reads with ETag/If-Match and
// list fields=/-sort/422 (140/141 remainder), audit list validation.
describe('core r6 plugin/api/db3', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r6-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R6', adminUsername: 'owner', adminEmail: 'o@h.test', adminPassword: 'SuperSecret123!' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'o@h.test', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie).toBeTruthy();
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('plugin health lives in its own table, imports the legacy settings record, and clears per plugin', async () => {
    const conn = getDatabase();
    // Legacy record as older builds stored it. Dialect-neutral tables/adapter:
    // this suite also runs on PostgreSQL/MySQL, where there is no sqlite handle.
    const { siteSettings, pluginHealth } = schemaFor(conn.db);
    const now = new Date().toISOString();
    await conn.db.insert(siteSettings).values({
      key: 'plugin_health',
      value: JSON.stringify({ legacyplug: { failures: 3, lastFailureAt: now, crashes: [{ at: now, message: 'old crash' }] } }),
      isPublic: false,
      updatedAt: now,
    }).onConflictDoUpdate({ target: siteSettings.key, set: { value: JSON.stringify({ legacyplug: { failures: 3, lastFailureAt: now, crashes: [{ at: now, message: 'old crash' }] } }), updatedAt: now } });

    const imported = await readPluginHealth(conn.db);
    expect(imported.legacyplug?.failures).toBe(3);
    // Imported once: the legacy settings row is gone, the table row remains.
    const legacy = await execAll(conn.db.select({ key: siteSettings.key }).from(siteSettings).where(eq(siteSettings.key, 'plugin_health')));
    expect(legacy).toHaveLength(0);
    const rows = await execAll(conn.db.select({ slug: pluginHealth.slug, failures: pluginHealth.failures }).from(pluginHealth));
    expect(rows).toContainEqual({ slug: 'legacyplug', failures: 3 });

    await recordPluginHealthFailure(conn.db, 'legacyplug', 'new crash');
    await recordPluginHealthFailure(conn.db, 'otherplug', 'boom');
    const after = await readPluginHealth(conn.db);
    expect(after.legacyplug?.failures).toBe(4);
    expect(after.legacyplug?.crashes.at(-1)?.message).toBe('new crash');
    expect(after.otherplug?.failures).toBe(1);

    await clearPluginHealth(conn.db, 'legacyplug');
    const cleared = await readPluginHealth(conn.db);
    expect(cleared.legacyplug).toBeUndefined();
    expect(cleared.otherplug?.failures).toBe(1);
  });

  it('diagnostics reset clears the failure record of a real plugin and 404s unknown slugs', async () => {
    const list = await send('GET', '/api/v1/plugins');
    const items = ((await list.json()) as { data: { items: Array<{ slug: string }> } }).data.items;
    expect(items.length).toBeGreaterThan(0);
    const slug = items[0]!.slug;
    await recordPluginHealthFailure(getDatabase().db, slug, 'r6 crash');
    const before = await send('GET', `/api/v1/plugins/${slug}/diagnostics`);
    expect(((await before.json()) as { data: { failureCount: number } }).data.failureCount).toBeGreaterThan(0);

    const reset = await send('POST', `/api/v1/plugins/${slug}/diagnostics/reset`);
    expect(reset.status).toBe(200);
    const after = await send('GET', `/api/v1/plugins/${slug}/diagnostics`);
    const data = ((await after.json()) as { data: { failureCount: number; crashes: unknown[]; logs: unknown[] } }).data;
    expect(data.failureCount).toBe(0);
    expect(data.crashes).toEqual([]);

    const missing = await send('POST', '/api/v1/plugins/no-such-plugin-r6/diagnostics/reset');
    expect(missing.status).toBe(404);
  });

  it('redirects: single read ETag/304, If-Match guard, list fields/-sort/422', async () => {
    for (const fromPath of ['/old-b', '/old-a']) {
      const res = await send('POST', '/api/v1/redirects', { fromPath, toUrl: '/new', statusCode: 301 });
      expect(res.status).toBe(201);
    }
    const list = await send('GET', '/api/v1/redirects?sort=fromPath&fields=id,fromPath');
    expect(list.status).toBe(200);
    const items = ((await list.json()) as { data: { items: Array<Record<string, unknown>> } }).data.items;
    expect(items.map((i) => i.fromPath)).toEqual(['/old-a', '/old-b']);
    expect(Object.keys(items[0]!).sort()).toEqual(['fromPath', 'id']);

    const badField = await send('GET', '/api/v1/redirects?fields=nope');
    expect(badField.status).toBe(422);
    const badSort = await send('GET', '/api/v1/redirects?sort=nope');
    expect(badSort.status).toBe(422);

    const id = String(items[0]!.id);
    const single = await send('GET', `/api/v1/redirects/${id}`);
    expect(single.status).toBe(200);
    const etag = single.headers.get('etag');
    expect(etag).toBeTruthy();
    const cached = await send('GET', `/api/v1/redirects/${id}`, undefined, { 'If-None-Match': etag! });
    expect(cached.status).toBe(304);

    const stale = await send('PATCH', `/api/v1/redirects/${id}`, { toUrl: '/elsewhere' }, { 'If-Match': '"stale"' });
    expect(stale.status).toBe(412);
    const fresh = await send('PATCH', `/api/v1/redirects/${id}`, { toUrl: '/elsewhere' }, { 'If-Match': etag! });
    expect(fresh.status).toBe(200);

    const missing = await send('GET', '/api/v1/redirects/no-such-id-r6');
    expect(missing.status).toBe(404);
  });

  it('no-code routes: single read ETag/304 and If-Match guard on update/delete', async () => {
    const created = await send('POST', '/api/v1/routes', { method: 'GET', path: '/r6-hello', action: 'redirect', target: '/cards', status: 302 });
    expect(created.status).toBe(201);
    const route = ((await created.json()) as { data: { id: string } }).data;
    const single = await send('GET', `/api/v1/routes/${route.id}`);
    expect(single.status).toBe(200);
    const etag = single.headers.get('etag');
    expect(etag).toBeTruthy();
    expect((await send('GET', `/api/v1/routes/${route.id}`, undefined, { 'If-None-Match': etag! })).status).toBe(304);
    expect((await send('DELETE', `/api/v1/routes/${route.id}`, undefined, { 'If-Match': '"stale"' })).status).toBe(412);
    expect((await send('DELETE', `/api/v1/routes/${route.id}`, undefined, { 'If-Match': etag! })).status).toBe(200);
    expect((await send('GET', `/api/v1/routes/${route.id}`)).status).toBe(404);
  });

  it('audit list: fields= sparse fieldsets and 422 on unknown field/order/limit', async () => {
    const ok = await send('GET', '/api/v1/audit?limit=5&fields=seq,action');
    expect(ok.status).toBe(200);
    const items = ((await ok.json()) as { data: { items: Array<Record<string, unknown>> } }).data.items;
    expect(items.length).toBeGreaterThan(0);
    expect(Object.keys(items[0]!).sort()).toEqual(['action', 'seq']);

    expect((await send('GET', '/api/v1/audit?fields=nope')).status).toBe(422);
    expect((await send('GET', '/api/v1/audit?order=sideways')).status).toBe(422);
    expect((await send('GET', '/api/v1/audit?limit=abc')).status).toBe(422);
    expect((await send('GET', '/api/v1/audit?limit=0')).status).toBe(422);
  });
});
