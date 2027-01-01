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
import { eq } from 'drizzle-orm';
import { webhookDeliveries, webhooks } from '../../src/server/db/schema.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { rotateSecrets } from '../../src/server/services/ai/secret-rotation.js';
import {
  createWebhook,
  deliverWebhookJob,
  dispatchWebhookEvent,
  listWebhookDeliveries,
  listWebhooks,
  purgeOldWebhookDeliveries,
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

  it('rejects unknown events and credential/fragment URLs, and de-duplicates events', async () => {
    const post = (body: unknown) =>
      fetch(`${baseUrl}/api/v1/webhooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify(body),
      });
    const unknown = await post({ name: 'Typo', url: 'https://example.com/hook', events: ['content.published'] });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe('INVALID_WEBHOOK_EVENT');

    for (const url of ['https://user:pass@example.com/hook', 'https://example.com/hook#frag']) {
      const res = await post({ name: 'Bad URL', url, events: ['save_post'] });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_WEBHOOK_URL');
    }

    const dup = await post({ name: 'Dup', url: 'https://example.com/dup', events: ['save_post', 'save_post', 'deleted_post'] });
    expect(dup.status).toBe(201);
    const dupBody = (await dup.json()) as { data: { webhook: { id: string; events: string[] } } };
    expect(dupBody.data.webhook.events).toEqual(['save_post', 'deleted_post']);

    const badUpdate = await fetch(`${baseUrl}/api/v1/webhooks/${dupBody.data.webhook.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ events: ['nope'] }),
    });
    expect(badUpdate.status).toBe(400);
  });

  it('seals the signing secret at rest, still delivers legacy plain rows, and survives key rotation', async () => {
    const prevKey = process.env.MAYO_SECRET_KEY;
    const prevPrev = process.env.MAYO_SECRET_KEY_PREVIOUS;
    const OLD = 'old-key-old-key-old-key-old-key-0123456789';
    const NEW = 'new-key-new-key-new-key-new-key-9876543210';
    try {
      process.env.MAYO_SECRET_KEY = OLD;
      delete process.env.MAYO_SECRET_KEY_PREVIOUS;
      const { db } = getDatabase(dbPath);
      const { webhook, secret } = await createWebhook(db, { name: 'Sealed', url: 'https://example.com/sealed', events: ['save_post'] });
      const [row] = await db.select().from(webhooks).where(eq(webhooks.id, webhook.id));
      expect(row!.secret.startsWith('enc1:')).toBe(true);
      expect(row!.secret).not.toContain(secret);

      const signWith = async (deliveryId: string) => {
        let sig = '';
        let ts = '';
        let body = '';
        await deliverWebhookJob(db, deliveryId, {
          allowPrivate: true,
          fetchFn: async (_url, init) => {
            const hdrs = (init?.headers ?? {}) as Record<string, string>;
            sig = hdrs['X-Mayo-Signature-256'] ?? '';
            ts = hdrs['X-Mayo-Timestamp'] ?? '';
            body = String(init?.body ?? '');
            return new Response('ok', { status: 200 });
          },
        });
        expect(sig).toBe(signWebhookPayload(secret, ts, body));
      };

      const [first] = await dispatchWebhookEvent(db, 'save_post', { n: 1 }, webhook.id);
      await signWith(first!);

      // Legacy plain-text row (created before sealing, or with no key set) still signs.
      await db.update(webhooks).set({ secret }).where(eq(webhooks.id, webhook.id));
      const [legacy] = await dispatchWebhookEvent(db, 'save_post', { n: 2 }, webhook.id);
      await signWith(legacy!);

      // Re-seal under the old key, rotate the site key, retire the old one.
      const { webhook: sealed2, secret: secret2 } = await createWebhook(db, { name: 'Sealed2', url: 'https://example.com/sealed2', events: ['save_post'] });
      process.env.MAYO_SECRET_KEY = NEW;
      process.env.MAYO_SECRET_KEY_PREVIOUS = OLD;
      const report = await rotateSecrets(getDatabase(dbPath));
      // Earlier hooks in this database were sealed under the site key, so only this one is checked.
      expect(report.unreadable).not.toContain(`webhooks:${sealed2.id}`);
      delete process.env.MAYO_SECRET_KEY_PREVIOUS;
      const [third] = await dispatchWebhookEvent(db, 'save_post', { n: 3 }, sealed2.id);
      let sig = '';
      let ts = '';
      let body = '';
      await deliverWebhookJob(db, third!, {
        allowPrivate: true,
        fetchFn: async (_url, init) => {
          const hdrs = (init?.headers ?? {}) as Record<string, string>;
          sig = hdrs['X-Mayo-Signature-256'] ?? '';
          ts = hdrs['X-Mayo-Timestamp'] ?? '';
          body = String(init?.body ?? '');
          return new Response('ok', { status: 200 });
        },
      });
      expect(sig).toBe(signWebhookPayload(secret2, ts, body));
    } finally {
      if (prevKey === undefined) delete process.env.MAYO_SECRET_KEY;
      else process.env.MAYO_SECRET_KEY = prevKey;
      if (prevPrev === undefined) delete process.env.MAYO_SECRET_KEY_PREVIOUS;
      else process.env.MAYO_SECRET_KEY_PREVIOUS = prevPrev;
    }
  });

  it('rotates the signing secret: new secret shown once, old signature no longer used', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook, secret: oldSecret } = await createWebhook(db, { name: 'Rotate', url: 'https://example.com/rotate', events: ['save_post'] });

    expect((await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/rotate-secret`, { method: 'POST' })).status).toBe(401);
    const missing = await fetch(`${baseUrl}/api/v1/webhooks/nope/rotate-secret`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(missing.status).toBe(404);
    const short = await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/rotate-secret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ secret: 'short' }),
    });
    expect(short.status).toBe(400);

    const res = await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/rotate-secret`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { secret: string; webhook: { id: string } } };
    expect(body.data.secret.length).toBeGreaterThanOrEqual(16);
    expect(body.data.secret).not.toBe(oldSecret);
    expect(JSON.stringify(body.data.webhook)).not.toContain(body.data.secret);

    const [deliveryId] = await dispatchWebhookEvent(db, 'save_post', { n: 1 }, webhook.id);
    let sig = '';
    let ts = '';
    let sent = '';
    await deliverWebhookJob(db, deliveryId!, {
      allowPrivate: true,
      fetchFn: async (_url, init) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        sig = hdrs['X-Mayo-Signature-256'] ?? '';
        ts = hdrs['X-Mayo-Timestamp'] ?? '';
        sent = String(init?.body ?? '');
        return new Response('ok', { status: 200 });
      },
    });
    expect(sig).toBe(signWebhookPayload(body.data.secret, ts, sent));
    expect(sig).not.toBe(signWebhookPayload(oldSecret, ts, sent));
  });

  it('redelivers a delivery as a new pending copy; wrong webhook or delivery is 404', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, { name: 'Replay', url: 'https://example.com/replay', events: ['save_post'] });
    const { webhook: other } = await createWebhook(db, { name: 'Other', url: 'https://example.com/other', events: ['save_post'] });
    const [deliveryId] = await dispatchWebhookEvent(db, 'save_post', { title: 'Hi', token: 'do-not-show' }, webhook.id);

    // The delivery log shows the payload with secret-looking values redacted.
    const [logged] = await listWebhookDeliveries(db, webhook.id);
    expect(logged!.payload).toMatchObject({ event: 'save_post', data: { title: 'Hi', token: '[redacted]' } });

    const url = `${baseUrl}/api/v1/webhooks/${webhook.id}/deliveries/${deliveryId}/redeliver`;
    expect((await fetch(url, { method: 'POST' })).status).toBe(401);
    const res = await fetch(url, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { data: { delivery: { id: string; status: string; event: string } } };
    expect(body.data.delivery.id).not.toBe(deliveryId);
    expect(body.data.delivery).toMatchObject({ status: 'pending', event: 'save_post' });
    const deliveries = await listWebhookDeliveries(db, webhook.id);
    expect(deliveries).toHaveLength(2);
    // Same payload, except `id` names the new delivery and `timestamp` is
    // fresh, so a replay does not look like a captured old delivery (145/146).
    const replayed = deliveries.find((d) => d.id === body.data.delivery.id)?.payload as Record<string, unknown>;
    const original = deliveries.find((d) => d.id === deliveryId)?.payload as Record<string, unknown>;
    expect(replayed.id).toBe(body.data.delivery.id);
    expect(Date.parse(replayed.timestamp as string)).toBeGreaterThanOrEqual(Date.parse(original.timestamp as string));
    expect({ ...replayed, id: original.id, timestamp: original.timestamp }).toEqual(original);

    expect((await fetch(`${baseUrl}/api/v1/webhooks/${other.id}/deliveries/${deliveryId}/redeliver`, { method: 'POST', headers: { Cookie: adminCookie } })).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/deliveries/nope/redeliver`, { method: 'POST', headers: { Cookie: adminCookie } })).status).toBe(404);
  });

  it('refuses to redeliver while the webhook is turned off, with a clear error and no new delivery', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, { name: 'Off Replay', url: 'https://example.com/off-replay', events: ['save_post'] });
    const [deliveryId] = await dispatchWebhookEvent(db, 'save_post', { title: 'Hi' }, webhook.id);
    await db.update(webhooks).set({ isActive: false }).where(eq(webhooks.id, webhook.id));

    const res = await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/deliveries/${deliveryId}/redeliver`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { success: boolean; error: { code: string; message: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('WEBHOOK_DISABLED');
    expect(body.error.message).toMatch(/turned off/i);
    expect(body.error.message).toMatch(/turn it on/i);
    expect(await listWebhookDeliveries(db, webhook.id)).toHaveLength(1);
  });

  it('pages and filters the delivery log, validates status, and 404s an unknown webhook', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, { name: 'Paged', url: 'https://example.com/paged', events: ['save_post'] });
    for (let i = 0; i < 3; i++) await dispatchWebhookEvent(db, 'save_post', { i }, webhook.id);
    const [one] = await listWebhookDeliveries(db, webhook.id);
    await deliverWebhookJob(db, one!.id, { allowPrivate: true, fetchFn: async () => new Response('ok', { status: 200 }) });

    const page = await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/deliveries?page=2&limit=2`, { headers: { Cookie: adminCookie } });
    expect(page.status).toBe(200);
    const pageBody = (await page.json()) as { data: { items: unknown[] }; meta: { pagination: { total: number; page: number; limit: number; totalPages: number } } };
    expect(pageBody.data.items).toHaveLength(1);
    expect(pageBody.meta.pagination).toEqual({ total: 3, page: 2, limit: 2, totalPages: 2 });

    const filtered = await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/deliveries?status=success`, { headers: { Cookie: adminCookie } });
    const filteredBody = (await filtered.json()) as { data: { items: Array<{ status: string }> }; meta: { pagination: { total: number } } };
    expect(filteredBody.data.items).toHaveLength(1);
    expect(filteredBody.data.items[0]!.status).toBe('success');
    expect(filteredBody.meta.pagination.total).toBe(1);

    expect((await fetch(`${baseUrl}/api/v1/webhooks/${webhook.id}/deliveries?status=bogus`, { headers: { Cookie: adminCookie } })).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/v1/webhooks/nope/deliveries`, { headers: { Cookie: adminCookie } })).status).toBe(404);
  });

  it('does not send queued deliveries while turned off, except an explicit test', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, { name: 'Paused', url: 'https://example.com/paused', events: ['save_post'], isActive: false });
    const [deliveryId] = await dispatchWebhookEvent(db, 'save_post', { n: 1 }, webhook.id);
    let calls = 0;
    const skipped = await deliverWebhookJob(db, deliveryId!, {
      allowPrivate: true,
      fetchFn: async () => {
        calls++;
        return new Response('ok', { status: 200 });
      },
    });
    expect(calls).toBe(0);
    expect(skipped.status).toBe('failed');
    expect(skipped.responseBody).toMatch(/turned off/i);

    const [testId] = await dispatchWebhookEvent(db, 'webhook:test', { n: 2 }, webhook.id);
    const sent = await deliverWebhookJob(db, testId!, {
      allowPrivate: true,
      fetchFn: async () => {
        calls++;
        return new Response('ok', { status: 200 });
      },
    });
    expect(calls).toBe(1);
    expect(sent.status).toBe('success');
  });

  it('bridges comment_post and form_submitted (without form fields), payload id is the delivery id (tasks 145/146)', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, {
      name: 'Comments and forms',
      url: 'https://example.com/comments-forms',
      events: ['comment_post', 'form_submitted'],
    });
    await pluginEngine.hooks.emit('comment_post', { commentId: 'c1', postId: 'p1', status: 'approved', authorName: 'Ada', userId: null, parentId: null, content: 'Nice post' });
    await pluginEngine.hooks.emit('form_submitted', { form: 'contact', submissionId: 's1', fields: { email: 'ada@example.com', message: 'secret words' } });
    let deliveries: Awaited<ReturnType<typeof listWebhookDeliveries>> = [];
    await vi.waitFor(async () => {
      deliveries = await listWebhookDeliveries(db, webhook.id);
      expect(deliveries.length).toBe(2);
    }, { timeout: 3000, interval: 50 });
    const byEvent = Object.fromEntries(deliveries.map((d) => [d.event, d]));
    const commentPayload = byEvent.comment_post!.payload as { id: string; event: string; data: Record<string, unknown> };
    expect(commentPayload.id).toBe(byEvent.comment_post!.id);
    expect(commentPayload.data.commentId).toBe('c1');
    const formPayload = byEvent.form_submitted!.payload as { id: string; data: Record<string, unknown> };
    expect(formPayload.id).toBe(byEvent.form_submitted!.id);
    // What visitors typed stays on the site; receivers get the ids only.
    expect(formPayload.data).toEqual({ form: 'contact', submissionId: 's1' });
    expect(JSON.stringify(formPayload)).not.toContain('secret words');
  });

  it('purges finished deliveries older than 30 days, keeps pending and recent ones (task 146)', async () => {
    const { db } = getDatabase(dbPath);
    const { webhook } = await createWebhook(db, { name: 'Purge', url: 'https://example.com/purge', events: ['save_post'] });
    const now = Date.UTC(2026, 5, 1);
    const seed = async (id: string, status: string, ageDays: number) => {
      await db.insert(webhookDeliveries).values({
        id, webhookId: webhook.id, event: 'save_post', payloadJson: '{}', status,
        attempts: 1, createdAt: new Date(now - ageDays * 24 * 60 * 60 * 1000).toISOString(),
      });
    };
    await seed('purge-old-success', 'success', 31);
    await seed('purge-old-failed', 'failed', 40);
    await seed('purge-old-pending', 'pending', 40);
    await seed('purge-recent', 'success', 2);
    expect(await purgeOldWebhookDeliveries(db, now)).toBe(2);
    const left = (await listWebhookDeliveries(db, webhook.id)).map((d) => d.id).sort();
    expect(left).toEqual(['purge-old-pending', 'purge-recent']);
    // A busy site can owe more than one batch: one purge run clears them all.
    for (let i = 0; i < 1005; i++) await seed(`purge-bulk-${i}`, 'success', 31);
    expect(await purgeOldWebhookDeliveries(db, now)).toBe(1005);
  });

  it('turns itself off after repeated exhausted failures, but not after a success in between', async () => {
    const { db } = getDatabase(dbPath);
    const seed = async (webhookId: string, status: 'failed' | 'success', attempts: number, minute: number) => {
      const id = `seed-${webhookId}-${minute}-${status}`;
      await db.insert(webhookDeliveries).values({
        id,
        webhookId,
        event: 'save_post',
        payloadJson: JSON.stringify({ event: 'save_post', data: {} }),
        status,
        attempts,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
      });
      return id;
    };

    // Owner default (2026-12-29): auto-disable after 10 consecutive exhausted failures.
    const { webhook } = await createWebhook(db, { name: 'Dead endpoint', url: 'https://example.com/dead', events: ['save_post'] });
    for (let m = 1; m <= 9; m++) await seed(webhook.id, 'failed', 6, m);
    const current = await seed(webhook.id, 'failed', 5, 10);
    await expect(
      deliverWebhookJob(db, current, { allowPrivate: true, fetchFn: async () => new Response('gone', { status: 500 }) })
    ).rejects.toThrow('HTTP 500');
    expect((await listWebhooks(db)).find((w) => w.id === webhook.id)?.isActive).toBe(false);

    const { webhook: alive } = await createWebhook(db, { name: 'Flaky', url: 'https://example.com/flaky', events: ['save_post'] });
    for (let m = 1; m <= 9; m++) await seed(alive.id, 'failed', 6, m);
    await seed(alive.id, 'success', 1, 10);
    const current2 = await seed(alive.id, 'failed', 5, 11);
    await expect(
      deliverWebhookJob(db, current2, { allowPrivate: true, fetchFn: async () => new Response('gone', { status: 500 }) })
    ).rejects.toThrow('HTTP 500');
    expect((await listWebhooks(db)).find((w) => w.id === alive.id)?.isActive).toBe(true);
  });
});
