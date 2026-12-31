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
import { claimPluginPage, releasePluginPages } from '../../src/server/services/plugins/plugin-pages.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import {
  jobFilterName,
  listDeadJobs,
  listJobs,
  registerJobHandler,
  runDueJobs,
  scheduleJob,
  stopPluginSchedules,
} from '../../src/server/services/plugins/plugin-schedules.js';
import { setNoCodeGetPaths } from '../../src/server/services/routes/no-code-shapes.js';

// Round 5 plugin/API/DB leftovers: wp-json 405, content-list fields=/-sort,
// plugin page vs no-code route refusal, plugin job dead-letter history.
describe('core r5 plugin/api', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r5-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R5', adminUsername: 'owner', adminEmail: 'o@h.test', adminPassword: 'SuperSecret123!' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'o@h.test', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }];
    for (const title of ['Banana r5', 'apple r5']) {
      const res = await send('POST', '/api/v1/content/post', { title, status: 'published', contentBlocks: blocks });
      expect(res.status).toBe(201);
    }
  });
  afterAll(async () => {
    releasePluginPages('r5-test');
    setNoCodeGetPaths([]);
    stopPluginSchedules('r5plug');
    pluginEngine.removeAllForPlugin('r5plug');
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('wp-json: known address + wrong method is 405 with Allow, unknown stays 404', async () => {
    const del = await send('DELETE', '/wp-json/wp/v2/posts');
    expect(del.status).toBe(405);
    expect(del.headers.get('allow')).toBe('GET, POST');
    expect(((await del.json()) as { code: string }).code).toBe('rest_no_route');

    const put = await send('PUT', '/wp-json/wp/v2/types');
    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toBe('GET');

    const patch = await send('DELETE', '/wp-json/wp/v2/categories');
    expect(patch.status).toBe(405);
    expect(patch.headers.get('allow')).toBe('GET, POST');

    const root = await send('POST', '/wp-json');
    expect(root.status).toBe(405);
    expect(root.headers.get('allow')).toBe('GET');

    const unknown = await send('GET', '/wp-json/wp/v2/nope-unknown-xyz');
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { code: string }).code).toBe('rest_no_route');
  });

  it('content list: fields= sparse fieldset (id always kept), unknown field 422, -sort prefix', async () => {
    const res = await send('GET', '/api/v1/content/post?search=r5&fields=title,slug');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { items: Array<Record<string, unknown>> } };
    expect(body.data.items).toHaveLength(2);
    for (const item of body.data.items) expect(Object.keys(item).sort()).toEqual(['id', 'slug', 'title']);

    const bad = await send('GET', '/api/v1/content/post?fields=id,bogus');
    expect(bad.status).toBe(422);
    const badBody = (await bad.json()) as { error: { details?: Array<{ path: string; code: string }> } };
    expect(badBody.error.details?.[0]).toMatchObject({ path: 'fields', code: 'unknown_field' });

    const sorted = await send('GET', '/api/v1/content/post?search=r5&sort=-title&fields=title');
    expect(sorted.status).toBe(200);
    const sortedBody = (await sorted.json()) as { data: { items: Array<{ title: string }>; sort: { field: string; order: string } } };
    expect(sortedBody.data.items.map((i) => i.title)).toEqual(['Banana r5', 'apple r5']);
    expect(sortedBody.data.sort).toEqual({ field: 'title', order: 'desc' });
  });

  it('plugin page cannot claim a path a no-code GET route already answers (same shape)', () => {
    setNoCodeGetPaths(['/courses/:slug', '/about-team']);
    expect(claimPluginPage('/courses/:id', 'r5-test')).toMatch(/no-code|already/i);
    expect(claimPluginPage('/about-team', 'r5-test')).toMatch(/no-code|already/i);
    expect(claimPluginPage('/cart-r5', 'r5-test')).toBeNull();
    setNoCodeGetPaths([]);
  });

  it('plugin job that exhausts attempts lands in dead-letter history, not silently dropped', async () => {
    registerJobHandler('r5plug', 'always-fails');
    pluginEngine.filters.on(
      jobFilterName('r5plug', 'always-fails'),
      async () => {
        throw new Error('gateway down r5');
      },
      10,
      'r5plug'
    );
    const { id } = await scheduleJob('r5plug', 'always-fails', Date.now(), { order: 7 });
    let now = Date.now();
    for (let i = 0; i < 5; i++) {
      await runDueJobs(now);
      now += 50 * 60_000;
    }
    expect(await listJobs('r5plug')).toEqual([]);
    const dead = await listDeadJobs('r5plug');
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({ plugin: 'r5plug', id, name: 'always-fails', attempts: 5, data: { order: 7 } });
    expect(dead[0]?.error).toContain('gateway down r5');
    expect(dead[0]?.failedAt).toBeTruthy();
  });
});
