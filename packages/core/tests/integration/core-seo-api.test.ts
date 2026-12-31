import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import {
  clearQueueConcurrency, drainJobQueue, enqueueJob, getJobStats, getQueueConcurrency, JobValidationError,
  listJobs, processNextJob, registerJobHandler, setQueueConcurrency,
} from '../../src/server/services/jobs/job-queue.js';
import { createWebhook, deliverWebhookJob, dispatchWebhookEvent, listWebhookDeliveries } from '../../src/server/services/webhooks/webhook-service.js';

// example.com as a public host, answered locally (same as webhooks.test.ts).
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

describe('core SEO/API batch: jobs priority+queues (160), SEO fields (116), 405 + webhook body (QA5)', () => {
  let server: Server; let baseUrl: string; let tempBaseDir: string; let dbPath: string; let adminCookie: string;
  let prevBaseDir: string | undefined; let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR; prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-seo-api-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir; process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits(); publicRouteCache.invalidateAll();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address(); if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'SEO API', adminUsername: 'admin', adminEmail: 'admin@seo.test', adminPassword: 'Password123!' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@seo.test', password: 'Password123!' }),
    });
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase(); resetLoginRateLimits(); publicRouteCache.invalidateAll();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('jobs: higher priority runs first, named queue drains alone, invalid priority/queue refused', async () => {
    const { db } = getDatabase(dbPath);
    const order: string[] = [];
    registerJobHandler('seoapi:work', (p) => { order.push(String((p as { n: string }).n)); });
    const low = await enqueueJob(db, { type: 'seoapi:work', payload: { n: 'low' }, priority: -5, queue: 'bulk' });
    const high = await enqueueJob(db, { type: 'seoapi:work', payload: { n: 'high' }, priority: 10, queue: 'bulk' });
    const other = await enqueueJob(db, { type: 'seoapi:work', payload: { n: 'other' }, priority: 99, queue: 'mail' });
    expect(low.priority).toBe(-5); expect(high.queue).toBe('bulk');
    await expect(enqueueJob(db, { type: 'seoapi:work', priority: 1000 })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'seoapi:work', priority: 1.5 })).rejects.toBeInstanceOf(JobValidationError);
    await expect(enqueueJob(db, { type: 'seoapi:work', queue: 'Bad Queue!' })).rejects.toBeInstanceOf(JobValidationError);
    // Named queue only: mail's priority-99 job must not jump the bulk drain.
    expect(await drainJobQueue(db, 10, { queue: 'bulk' })).toBe(2);
    expect(order).toEqual(['high', 'low']);
    expect((await listJobs(db, { queue: 'mail' })).map((j) => j.id)).toEqual([other.id]);
    const stats = await getJobStats(db);
    expect(stats.byQueue.find((q) => q.queue === 'mail')?.pending).toBe(1);
    expect(stats.byQueue.find((q) => q.queue === 'bulk')?.completed).toBe(2);
    const res = await fetch(`${baseUrl}/api/v1/tools/jobs?queue=mail`, { headers: { Cookie: adminCookie } });
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { items: Array<{ id: string; queue: string; priority: number }> } };
    expect(body.data.items.map((j) => j.id)).toEqual([other.id]);
    expect(body.data.items[0]).toMatchObject({ queue: 'mail', priority: 99 });
    await processNextJob(db, new Date().toISOString(), { queue: 'mail' });
  });

  it('jobs: per-queue concurrency registry is validated and a queue drain uses it', async () => {
    const { db } = getDatabase(dbPath);
    try {
      expect(getQueueConcurrency('parallel')).toBe(1);
      setQueueConcurrency('parallel', 3);
      expect(getQueueConcurrency('parallel')).toBe(3);
      expect(() => setQueueConcurrency('parallel', 99)).toThrow(/concurrency/);
      expect(() => setQueueConcurrency('parallel', 0)).toThrow(/concurrency/);
      expect(() => setQueueConcurrency('Bad Queue!', 2)).toThrow(/queue/);
      setQueueConcurrency('parallel', null);
      expect(getQueueConcurrency('parallel')).toBe(1);

      let inFlight = 0; let maxInFlight = 0;
      registerJobHandler('seoapi:parallel', async () => {
        inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 60));
        inFlight -= 1;
      });
      for (let i = 0; i < 4; i += 1) {
        await enqueueJob(db, { type: 'seoapi:parallel', payload: { i }, queue: 'parallel' });
      }
      setQueueConcurrency('parallel', 3);
      // No explicit concurrency: the registered per-queue value applies.
      expect(await drainJobQueue(db, 10, { queue: 'parallel' })).toBe(4);
      expect(maxInFlight).toBeGreaterThan(1);
    } finally {
      clearQueueConcurrency();
    }
    expect(getQueueConcurrency('parallel')).toBe(1);
  });

  it('SEO fields: canonical + robots round-trip on posts and terms; noindex post leaves sitemap', async () => {
    const mk = async (slug: string, extra: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/v1/content/post`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ title: slug, slug, status: 'published', ...extra }),
      });
      expect(res.status).toBe(201);
      return (await res.json() as { data: { post: Record<string, unknown> } }).data.post;
    };
    const hidden = await mk('hidden-post', { canonicalUrl: 'https://example.com/original', seoRobots: 'noindex, follow' });
    expect(hidden.canonicalUrl).toBe('https://example.com/original');
    expect(hidden.seoRobots).toBe('noindex, follow');
    await mk('visible-post', {});
    const bad = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'bad', slug: 'bad-robots', status: 'draft', seoRobots: 'noindex; evil' }),
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(sitemap).toContain('visible-post');
    expect(sitemap).not.toContain('hidden-post');

    const termRes = await fetch(`${baseUrl}/api/v1/taxonomies/category/terms`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'News', slug: 'news', seoTitle: 'News SEO', seoDescription: 'All news', seoRobots: 'noindex' }),
    });
    expect(termRes.status).toBeLessThan(300);
    const termBody = await termRes.json() as { data: Record<string, unknown> };
    const term = (termBody.data.term ?? termBody.data) as Record<string, unknown>;
    expect(term.seoTitle).toBe('News SEO');
    expect(term.seoRobots).toBe('noindex');
  });

  it('405: wrong method on a known /api/v1 path answers Allow + envelope, unknown stays 404', async () => {
    const res = await fetch(`${baseUrl}/api/v1/tools/jobs`, { method: 'DELETE', headers: { Cookie: adminCookie } });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toContain('GET');
    const body = await res.json() as { success: boolean; error: { code: string; httpStatus: number } };
    expect(body.success).toBe(false);
    expect(body.error).toMatchObject({ code: 'METHOD_NOT_ALLOWED', httpStatus: 405 });
    const missing = await fetch(`${baseUrl}/api/v1/no-such-thing`, { method: 'DELETE', headers: { Cookie: adminCookie } });
    expect(missing.status).toBe(404);
  });

  it('webhook failure keeps the receiver response body in the delivery log', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, { name: 'Body', url: 'https://example.com/body', events: ['save_post'] });
    const [id] = await dispatchWebhookEvent(db, 'save_post', { test: true });
    await expect(deliverWebhookJob(db, id!, {
      allowPrivate: true,
      fetchFn: async () => new Response('receiver said no', { status: 500 }),
    })).rejects.toThrow('HTTP 500');
    const [delivery] = await listWebhookDeliveries(db, webhook.id);
    expect(delivery?.status).toBe('failed');
    expect(delivery?.responseStatus).toBe(500);
    expect(delivery?.responseBody).toContain('receiver said no');
  });

  it('plugin diagnostics include declared/approved permissions and pending jobs', async () => {
    const list = await (await fetch(`${baseUrl}/api/v1/plugins`, { headers: { Cookie: adminCookie } })).json() as {
      data: { items: Array<{ slug: string }> };
    };
    expect(list.data.items.length).toBeGreaterThan(0);
    const slug = list.data.items[0]!.slug;
    const res = await fetch(`${baseUrl}/api/v1/plugins/${slug}/diagnostics`, { headers: { Cookie: adminCookie } });
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { permissions: { declared: string[]; approved: string[] }; jobs: { pending: number } } };
    expect(Array.isArray(body.data.permissions.declared)).toBe(true);
    expect(Array.isArray(body.data.permissions.approved)).toBe(true);
    expect(body.data.jobs.pending).toBe(0);
  });
});
