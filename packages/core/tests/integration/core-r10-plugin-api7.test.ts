import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { webhookDeliveries } from '../../src/server/db/schema.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { enqueueJob } from '../../src/server/services/jobs/job-queue.js';
import { createWebhook } from '../../src/server/services/webhooks/webhook-service.js';

const cookieOf = (h: string | null) => h?.split(';')[0] ?? '';

describe('core R10 plugin/API7: webhook + job + plugin list gaps', () => {
  let server: Server; let base: string; let dir: string; let dbPath: string; let cookie: string;
  let prevSite: string | undefined; let prevDb: string | undefined;
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(init.headers ?? {}) } });

  beforeAll(async () => {
    prevSite = process.env.MAYO_SITE_DIR; prevDb = process.env.DATABASE_PATH;
    dir = mkdtempSync(join(tmpdir(), 'mayo-r10-')); dbPath = join(dir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = dir; process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits(); publicRouteCache.invalidateAll();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await fetch(`${base}/api/v1/setup/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'R10', adminUsername: 'admin', adminEmail: 'a@r10.test', adminPassword: 'Password123!' }) });
    const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@r10.test', password: 'Password123!' }) });
    cookie = cookieOf(login.headers.get('set-cookie'));
  });
  afterAll(async () => {
    closeDatabase(); resetLoginRateLimits(); publicRouteCache.invalidateAll();
    await new Promise<void>((r) => server.close(() => r()));
    if (prevSite === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prevSite;
    if (prevDb === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prevDb;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('webhook list filters/search/sort/fields, PATCH, delivery read/stats/bulk redeliver', async () => {
    const { db } = getDatabase(dbPath);
    const a = (await createWebhook(db, { name: 'Alpha hook', url: 'https://example.com/a', events: ['save_post'] }, { allowPrivate: true })).webhook;
    await createWebhook(db, { name: 'Beta hook', url: 'https://example.com/b', events: ['comment_post'], isActive: false }, { allowPrivate: true });
    const list = await (await call('/api/v1/webhooks?active=true&event=save_post&search=alpha&sort=name&fields=name,events')).json() as any;
    expect(list.meta.pagination.total).toBe(1);
    expect(list.data.items).toEqual([{ id: a.id, name: 'Alpha hook', events: ['save_post'] }]);
    expect((await call('/api/v1/webhooks?event=nope')).status).toBe(422);
    expect((await call('/api/v1/webhooks?sort=secret')).status).toBe(422);
    expect((await call('/api/v1/webhooks?fields=secret')).status).toBe(422);
    const patched = await call(`/api/v1/webhooks/${a.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Alpha renamed' }) });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as any).data.webhook.name).toBe('Alpha renamed');

    for (const [id, status, event] of [['d1', 'failed', 'save_post'], ['d2', 'success', 'save_post'], ['d3', 'failed', 'comment_post']] as const) {
      await execRun(db.insert(webhookDeliveries).values({ id, webhookId: a.id, event, payloadJson: '{"x":1}', status, attempts: 6, createdAt: new Date().toISOString(), deliveredAt: status === 'success' ? new Date().toISOString() : null }));
    }
    const filtered = await (await call(`/api/v1/webhooks/${a.id}/deliveries?status=failed&event=save_post`)).json() as any;
    expect(filtered.data.items.map((d: any) => d.id)).toEqual(['d1']);
    const one = await call(`/api/v1/webhooks/${a.id}/deliveries/d1`);
    expect(one.status).toBe(200); expect(one.headers.get('etag')).toBeTruthy();
    expect((await call(`/api/v1/webhooks/${a.id}/deliveries/d1`, { headers: { 'If-None-Match': one.headers.get('etag')! } })).status).toBe(304);
    expect((await call(`/api/v1/webhooks/${a.id}/deliveries/nope`)).status).toBe(404);
    const stats = await (await call(`/api/v1/webhooks/${a.id}/stats`)).json() as any;
    expect(stats.data.stats).toMatchObject({ total: 3, byStatus: { pending: 0, success: 1, failed: 2 } });
    expect(stats.data.stats.byEvent).toContainEqual({ event: 'save_post', total: 2, success: 1, failed: 1 });
    const bulk = await call(`/api/v1/webhooks/${a.id}/deliveries/redeliver-failed`, { method: 'POST', body: JSON.stringify({ limit: 1 }) });
    expect(bulk.status).toBe(202);
    expect(((await bulk.json()) as any).data).toMatchObject({ queued: 1, remainingFailed: 1 });
    expect((await call(`/api/v1/webhooks/${a.id}/deliveries/redeliver-failed`, { method: 'POST', body: JSON.stringify({ limit: 0 }) })).status).toBe(422);
  });

  it('job list due/search/sort/fields and PATCH reschedule guards', async () => {
    const { db } = getDatabase(dbPath);
    const soon = await enqueueJob(db, { type: 'r10:soon', runAt: new Date(Date.now() + 3_600_000).toISOString(), uniqueKey: 'r10-soon' });
    await enqueueJob(db, { type: 'r10:late', runAt: new Date(Date.now() - 3_600_000).toISOString() });
    const list = await (await call('/api/v1/tools/jobs?due=upcoming&search=soon&sort=runAt&fields=type,runAt')).json() as any;
    expect(list.data.items).toEqual([{ id: soon.id, type: 'r10:soon', runAt: soon.runAt }]);
    expect((await call('/api/v1/tools/jobs?due=whenever')).status).toBe(422);
    expect((await call('/api/v1/tools/jobs?fields=payloadJson')).status).toBe(422);
    const later = new Date(Date.now() + 7_200_000).toISOString();
    const moved = await call(`/api/v1/tools/jobs/${soon.id}`, { method: 'PATCH', body: JSON.stringify({ runAt: later, maxAttempts: 5 }) });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as any).data.job).toMatchObject({ runAt: later, maxAttempts: 5, status: 'pending' });
    expect((await call(`/api/v1/tools/jobs/${soon.id}`, { method: 'PATCH', body: JSON.stringify({ runAt: 'nope' }) })).status).toBe(422);
    expect((await call(`/api/v1/tools/jobs/${soon.id}`, { method: 'PATCH', body: JSON.stringify({}) })).status).toBe(422);
    expect((await call('/api/v1/tools/jobs/nope', { method: 'PATCH', body: JSON.stringify({ runAt: later }) })).status).toBe(404);
    await call(`/api/v1/tools/jobs/${soon.id}/cancel`, { method: 'POST' });
    expect((await call(`/api/v1/tools/jobs/${soon.id}`, { method: 'PATCH', body: JSON.stringify({ runAt: later }) })).status).toBe(404);
  });

  it('plugin list filters/sort/fields/paging and single read with ETag', async () => {
    const all = await (await call('/api/v1/plugins')).json() as any;
    expect(all.data.items.length).toBeGreaterThan(0);
    expect(all.meta.pagination.total).toBe(all.data.items.length);
    const slug = all.data.items[0].slug as string;
    const filtered = await (await call(`/api/v1/plugins?search=${slug}&fields=slug,name&sort=slug&page=1&limit=1`)).json() as any;
    expect(filtered.data.items[0]).toEqual({ slug, name: all.data.items[0].name });
    expect(filtered.meta.pagination).toMatchObject({ page: 1, limit: 1 });
    expect((await call('/api/v1/plugins?active=maybe')).status).toBe(422);
    expect((await call('/api/v1/plugins?fields=secret')).status).toBe(422);
    const one = await call(`/api/v1/plugins/${slug}`);
    expect(one.status).toBe(200); expect(one.headers.get('etag')).toBeTruthy();
    expect(((await one.clone().json()) as any).data.plugin.slug).toBe(slug);
    expect((await call(`/api/v1/plugins/${slug}`, { headers: { 'If-None-Match': one.headers.get('etag')! } })).status).toBe(304);
    expect((await call('/api/v1/plugins/no-such-plugin-r10')).status).toBe(404);
    expect((await fetch(`${base}/api/v1/plugins/${slug}`)).status).toBe(401);
  });
});
