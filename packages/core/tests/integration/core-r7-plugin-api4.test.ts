import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { listJobs } from '../../src/server/services/plugins/plugin-schedules.js';

// Round 7 plugin/API leftovers: comment cursor paging + single-read ETag and
// If-Match writes (140/141), webhook single-read ETag + If-Match, retry /
// discard from the plugin-job dead-letter history, manifest-declared plugin
// jobs (139) and dashboard widgets (155).
const PERMS = ['schedules', 'rest:register'];
const CODE = `module.exports = {
  register(ctx) {
    ctx.schedules.on('remind', async () => {});
    const r = ctx.createRouter();
    r.post('/queue', async (q, s) => {
      try { s.json(await ctx.schedules.at(q.body.name, q.body.when, q.body.data)); } catch (e) { s.status(400).json({ error: e.message }); }
    }, { auth: 'user' });
    ctx.mountApiRouter('/', r);
  },
};`;

describe('core r7 plugin/api4', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r7-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R7', adminUsername: 'owner', adminEmail: 'o@h.test', adminPassword: 'SuperSecret123!' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'o@h.test', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toBeTruthy();

    const zip = new AdmZip();
    zip.addFile('carts/plugin.json', Buffer.from(JSON.stringify({
      slug: 'carts', name: 'Carts', version: '1.0.0', entry: 'index.cjs', permissions: PERMS,
      jobs: [{ name: 'remind', description: 'Abandoned-cart reminder' }],
      dashboardWidgets: [
        { id: 'open-carts', title: 'Open carts', description: 'Carts waiting for checkout' },
        { id: 'revenue', title: 'Revenue', permission: 'settings:manage' },
      ],
    })));
    zip.addFile('carts/index.cjs', Buffer.from(CODE));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'carts.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/carts/toggle', { grantedPermissions: PERMS })).status).toBe(200);
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('comments page by cursor, read singly with ETag/304 and guard writes with If-Match', async () => {
    const post = await (await send('POST', '/api/v1/content/post', { title: 'Hello', slug: 'hello', status: 'published' })).json() as { data: { post: { id: string } } };
    const postId = post.data.post.id;
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await send('POST', '/api/v1/comments', { postId, authorName: `Reader ${i}`, authorEmail: `r${i}@h.test`, content: `Comment number ${i}` });
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { data: { id: string } }).data.id);
    }

    const page1 = await send('GET', '/api/v1/comments?limit=2');
    expect(page1.status).toBe(200);
    const body1 = (await page1.json()) as { data: { items: Array<{ id: string }>; nextCursor: string | null } };
    expect(body1.data.items).toHaveLength(2);
    expect(body1.data.nextCursor).toBeTruthy();
    expect(page1.headers.get('link')).toContain('rel="next"');

    const page2 = await send('GET', `/api/v1/comments?limit=2&cursor=${encodeURIComponent(body1.data.nextCursor!)}`);
    const body2 = (await page2.json()) as { data: { items: Array<{ id: string }>; nextCursor: string | null } };
    const seen = [...body1.data.items, ...body2.data.items].map((c) => c.id);
    expect(new Set(seen).size).toBe(3);
    expect(body2.data.nextCursor).toBeNull();

    const bad = await send('GET', '/api/v1/comments?cursor=not-a-cursor');
    expect(bad.status).toBe(422);

    const one = await send('GET', `/api/v1/comments/${ids[0]}`);
    expect(one.status).toBe(200);
    const etag = one.headers.get('etag');
    expect(etag).toBeTruthy();
    expect((await send('GET', `/api/v1/comments/${ids[0]}`, undefined, { 'If-None-Match': etag! })).status).toBe(304);
    expect((await send('GET', '/api/v1/comments/nope')).status).toBe(404);

    const stale = await send('PATCH', `/api/v1/comments/${ids[0]}`, { status: 'approved' }, { 'If-Match': '"stale"' });
    expect(stale.status).toBe(412);
    const ok = await send('PATCH', `/api/v1/comments/${ids[0]}`, { status: 'approved' }, { 'If-Match': etag! });
    expect(ok.status).toBe(200);
    const staleDelete = await send('DELETE', `/api/v1/comments/${ids[1]}`, undefined, { 'If-Match': '"stale"' });
    expect(staleDelete.status).toBe(412);
  });

  it('webhooks read singly with ETag/304 and guard writes with If-Match', async () => {
    // Seeded through the service: this sandbox resolves public names to private
    // addresses, so the HTTP create would (correctly) answer SSRF_BLOCKED.
    const { createWebhook } = await import('../../src/server/services/webhooks/webhook-service.js');
    const created = await createWebhook(getDatabase().db, { name: 'Hook', url: 'https://example.com/hook', events: ['save_post'] }, { allowPrivate: true });
    const id = created.webhook.id;
    const one = await send('GET', `/api/v1/webhooks/${id}`);
    expect(one.status).toBe(200);
    const etag = one.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(JSON.stringify(await one.json())).not.toContain('secret');
    expect((await send('GET', `/api/v1/webhooks/${id}`, undefined, { 'If-None-Match': etag! })).status).toBe(304);
    expect((await send('GET', '/api/v1/webhooks/nope')).status).toBe(404);
    expect((await send('PUT', `/api/v1/webhooks/${id}`, { name: 'Renamed' }, { 'If-Match': '"stale"' })).status).toBe(412);
    expect((await send('PUT', `/api/v1/webhooks/${id}`, { name: 'Renamed' }, { 'If-Match': etag! })).status).toBe(200);
    expect((await send('DELETE', `/api/v1/webhooks/${id}`, undefined, { 'If-Match': '"stale"' })).status).toBe(412);
    expect((await send('DELETE', `/api/v1/webhooks/${id}`)).status).toBe(200);
  });

  it('manifest jobs are enforced and dashboard widgets are listed', async () => {
    const declared = await send('POST', '/api/v1/carts/queue', { name: 'remind', when: Date.now() + 60_000, data: { to: 'a@h.test' } });
    expect(declared.status).toBe(200);
    const undeclared = await send('POST', '/api/v1/carts/queue', { name: 'sneaky', when: Date.now() + 60_000, data: {} });
    expect(undeclared.status).toBe(400);
    expect(JSON.stringify(await undeclared.json())).toContain('jobs');

    const widgets = await send('GET', '/api/v1/plugins/dashboard-widgets');
    expect(widgets.status).toBe(200);
    const body = (await widgets.json()) as { data: { items: Array<{ plugin: string; id: string; title: string }> } };
    expect(body.data.items).toContainEqual(expect.objectContaining({ plugin: 'carts', id: 'open-carts', title: 'Open carts' }));
    expect(body.data.items).toContainEqual(expect.objectContaining({ plugin: 'carts', id: 'revenue' }));
  });

  it('a dead-letter job can be retried (re-queued, record cleared) or discarded', async () => {
    const { siteSettings } = await import('../../src/server/db/schema.js');
    const { db } = getDatabase();
    const now = new Date().toISOString();
    const deadId = '11111111-2222-4333-8444-555555555555';
    await db.insert(siteSettings).values({
      key: `plugin_job_dead:carts/${deadId}`,
      value: JSON.stringify({ name: 'remind', data: { to: 'dead@h.test' }, attempts: 5, createdAt: now, failedAt: now, error: 'gateway down' }),
      isPublic: false,
      updatedAt: now,
    });

    const retry = await send('POST', `/api/v1/plugins/carts/diagnostics/dead-jobs/${deadId}/retry`);
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as { data: { id: string; name: string } };
    expect(retryBody.data.name).toBe('remind');
    expect((await listJobs('carts')).some((j) => j.id === retryBody.data.id && j.attempts === 0)).toBe(true);
    // Record cleared: a second retry finds nothing.
    expect((await send('POST', `/api/v1/plugins/carts/diagnostics/dead-jobs/${deadId}/retry`)).status).toBe(404);

    const dead2 = '22222222-3333-4444-8555-666666666666';
    await db.insert(siteSettings).values({
      key: `plugin_job_dead:carts/${dead2}`,
      value: JSON.stringify({ name: 'remind', data: {}, attempts: 5, createdAt: now, failedAt: now, error: 'x' }),
      isPublic: false,
      updatedAt: now,
    });
    expect((await send('DELETE', `/api/v1/plugins/carts/diagnostics/dead-jobs/${dead2}`)).status).toBe(200);
    expect((await send('DELETE', `/api/v1/plugins/carts/diagnostics/dead-jobs/${dead2}`)).status).toBe(404);
    expect((await send('POST', '/api/v1/plugins/nope/diagnostics/dead-jobs/x/retry')).status).toBe(404);
  });
});
