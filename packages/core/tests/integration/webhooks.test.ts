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
  createWebhook,
  deliverWebhookJob,
  dispatchWebhookEvent,
  listWebhookDeliveries,
  signWebhookPayload,
} from '../../src/server/services/webhooks/webhook-service.js';

// The tests use example.com as a public host. Answer it locally, so the suite does not depend on
// the DNS of the machine it runs on (some networks map public names into reserved ranges).
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Feature 3: Webhooks and Event-Driven Integrations', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-webhooks-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Webhooks Test Site',
        adminUsername: 'admin',
        adminEmail: 'admin@webhooks.test',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@webhooks.test', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('requires settings:manage auth and blocks SSRF private/loopback webhook URLs', async () => {
    expect((await fetch(`${baseUrl}/api/v1/webhooks`)).status).toBe(401);

    for (const ssrfUrl of [
      'http://127.0.0.1:8080/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://localhost:3000/hook',
    ]) {
      const res = await fetch(`${baseUrl}/api/v1/webhooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: 'SSRF', url: ssrfUrl, events: ['save_post'] }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('SSRF_BLOCKED');
    }
  });

  it('supports webhook CRUD via /api/v1/webhooks', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/webhooks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Deploy Hook',
        url: 'https://example.com/mayo-webhook',
        events: ['save_post', 'deleted_post'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { webhook: { id: string; name: string; events: string[] }; secret: string };
    };
    expect(created.data.secret.length).toBeGreaterThanOrEqual(16);

    const listRes = await fetch(`${baseUrl}/api/v1/webhooks`, { headers: { Cookie: adminCookie } });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data: { items: Array<{ id: string }> } };
    expect(listBody.data.items.some((w) => w.id === created.data.webhook.id)).toBe(true);

    const updateRes = await fetch(`${baseUrl}/api/v1/webhooks/${created.data.webhook.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ isActive: false, name: 'Deploy Hook Paused' }),
    });
    expect(updateRes.status).toBe(200);

    const delRes = await fetch(`${baseUrl}/api/v1/webhooks/${created.data.webhook.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
  });

  it('signs payloads with HMAC-SHA256, bridges save_post events, and logs delivery success/failure', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook, secret } = await createWebhook(db, {
      name: 'Post Sync',
      url: 'https://example.com/hook',
      events: ['save_post'],
    });

    // Creating a post triggers pluginEngine.hooks.emit('save_post', ...) -> event bridge queues delivery
    const postRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Webhook Post', slug: 'webhook-post', status: 'published' }),
    });
    expect(postRes.status).toBe(201);

    // The save_post bridge queues the delivery in the background, so poll briefly.
    let deliveries: Awaited<ReturnType<typeof listWebhookDeliveries>> = [];
    await vi.waitFor(async () => {
      deliveries = await listWebhookDeliveries(db, webhook.id);
      expect(deliveries.length).toBeGreaterThanOrEqual(1);
    }, { timeout: 3000, interval: 50 });
    const deliveryId = deliveries[0]!.id;

    let capturedSig = '';
    let capturedTs = '';
    let capturedBody = '';
    const okDelivery = await deliverWebhookJob(db, deliveryId, {
      allowPrivate: true,
      fetchFn: async (_url, init) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        capturedSig = hdrs['X-Mayo-Signature-256'] ?? '';
        capturedTs = hdrs['X-Mayo-Timestamp'] ?? '';
        capturedBody = String(init?.body ?? '');
        return new Response('ok', { status: 200 });
      },
    });
    expect(okDelivery.status).toBe('success');
    expect(okDelivery.responseStatus).toBe(200);
    expect(capturedSig).toBe(signWebhookPayload(secret, capturedTs, capturedBody));

    // Verify failed HTTP 500 marks delivery failed and throws for retry
    const [failId] = await dispatchWebhookEvent(db, 'save_post', { test: true });
    await expect(
      deliverWebhookJob(db, failId!, {
        allowPrivate: true,
        fetchFn: async () => new Response('Server Error', { status: 500 }),
      })
    ).rejects.toThrow('HTTP 500');

    const dlListRes = await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/deliveries`, {
      headers: { Cookie: adminCookie },
    });
    expect(dlListRes.status).toBe(200);
    const dlListBody = (await dlListRes.json()) as {
      data: { items: Array<{ id: string; status: string }> };
    };
    expect(dlListBody.data.items.find((d) => d.id === failId)?.status).toBe('failed');
  });

  it('POST /webhooks/:id/test queues one test delivery for that webhook and 404s for an unknown id', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, { name: 'Ping', url: 'https://example.com/ping', events: ['save_post'] });

    expect((await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/test`, { method: 'POST' })).status).toBe(401);

    const res = await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/test`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { data: { queuedDeliveries: string[] } };
    expect(body.data.queuedDeliveries).toHaveLength(1);
    const deliveries = await listWebhookDeliveries(db, webhook.id);
    expect(deliveries.find((d) => d.id === body.data.queuedDeliveries[0])?.event).toBe('webhook:test');

    const missing = await fetch(`${baseUrl}/api/v1/webhooks/no-such-webhook/test`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('WEBHOOK_NOT_FOUND');
  });

  it('pages the webhook list and reports meta.pagination', async () => {
    const { db } = getDatabase(dbPath);
    await createWebhook(db, { name: 'Paged A', url: 'https://example.com/a', events: ['save_post'] });
    await createWebhook(db, { name: 'Paged B', url: 'https://example.com/b', events: ['save_post'] });
    type Page = {
      data: { items: Array<{ id: string }>; supportedEvents: string[] };
      meta: { pagination: { total: number; page: number; limit: number; totalPages: number } };
    };
    const first = (await (await fetch(`${baseUrl}/api/v1/webhooks?limit=1&page=1`, { headers: { Cookie: adminCookie } })).json()) as Page;
    expect(first.data.items).toHaveLength(1);
    expect(first.data.supportedEvents).toContain('save_post');
    expect(first.meta.pagination).toMatchObject({ page: 1, limit: 1 });
    expect(first.meta.pagination.total).toBeGreaterThanOrEqual(2);
    expect(first.meta.pagination.totalPages).toBe(first.meta.pagination.total);
    const second = (await (await fetch(`${baseUrl}/api/v1/webhooks?limit=1&page=2`, { headers: { Cookie: adminCookie } })).json()) as Page;
    expect(second.data.items).toHaveLength(1);
    expect(second.data.items[0]!.id).not.toBe(first.data.items[0]!.id);
  });
});
