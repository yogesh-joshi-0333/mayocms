import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import {
  createWebhook,
  deliverWebhookJob,
  dispatchWebhookEvent,
  rotateWebhookSecret,
  verifyWebhookSignature,
} from '../../src/server/services/webhooks/webhook-service.js';

// Core API/DB batch: repeater + option labels + private fields + onDelete
// (150/151), cursor paging + 422 details + atomic If-Match (140/141),
// webhook registry + dual-signature rotation (145/146).
describe('core api/db batch', () => {
  let site: string;
  let server: Server;
  let base = '';
  let admin = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const ids: Record<string, string> = {};

  const send = async (method: string, path: string, body?: unknown, cookie = admin, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses
    let json: any = {};
    try { json = JSON.parse(text); } catch { /* 304 has no body */ }
    return { status: res.status, json, etag: res.headers.get('etag'), link: res.headers.get('link') };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-core-api-db-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!', databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' } }, '');
    const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'admin@example.com', password: 'SuperSecret123!' }) });
    admin = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(admin).toBeTruthy();

    for (const model of [
      { slug: 'author', label: 'Authors', fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] },
      { slug: 'book', label: 'Books', fields: [
        { name: 'title', label: 'Title', type: 'text', required: true },
        { name: 'author', label: 'Author', type: 'belongsTo', target: 'author', onDelete: 'restrict' },
      ] },
      { slug: 'note', label: 'Notes', fields: [
        { name: 'body', label: 'Body', type: 'text' },
        { name: 'author', label: 'Author', type: 'belongsTo', target: 'author', onDelete: 'cascade' },
      ] },
      { slug: 'product', label: 'Products', publicRead: true, fields: [
        { name: 'name', label: 'Name', type: 'text', required: true },
        { name: 'kind', label: 'Kind', type: 'select', options: ['a', 'b'], optionLabels: { a: 'Alpha kind' } },
        { name: 'cost', label: 'Cost', type: 'number', access: 'private' },
        { name: 'lines', label: 'Lines', type: 'repeater', subFields: [
          { name: 'label', label: 'Label', type: 'text', required: true },
          { name: 'qty', label: 'Qty', type: 'number' },
          { name: 'grade', label: 'Grade', type: 'select', options: ['x', 'y'], optionLabels: { x: 'Ex' } },
        ] },
      ] },
    ]) {
      const made = await send('POST', '/api/v1/schema/models', model);
      expect(made.status, JSON.stringify(made.json)).toBeLessThan(300);
    }
    ids.author = (await send('POST', '/api/v1/models/author', { name: 'Asha' })).json.data.id;
    ids.book = (await send('POST', '/api/v1/models/book', { title: 'T', author: ids.author })).json.data.id;
    ids.note = (await send('POST', '/api/v1/models/note', { body: 'n', author: ids.author })).json.data.id;
    for (let i = 0; i < 5; i++) {
      const r = await send('POST', '/api/v1/models/product', {
        name: `p${i}`, kind: 'a', cost: 42,
        lines: [{ label: 'one', qty: 2, grade: 'x' }, { label: 'two' }],
      });
      expect(r.status, JSON.stringify(r.json)).toBe(201);
      if (i === 0) ids.product = r.json.data.id;
    }
  }, 120_000);

  afterAll(async () => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('repeater + option labels round-trip; private field hidden from public, shown to admin', async () => {
    const anon = await send('GET', `/api/v1/models/product/${ids.product}`, undefined, '');
    expect(anon.status).toBe(200);
    expect(anon.json.data.lines).toEqual([{ label: 'one', qty: 2, grade: 'x' }, { label: 'two' }]);
    expect(anon.json.data).not.toHaveProperty('cost');
    const mine = await send('GET', `/api/v1/models/product/${ids.product}`);
    expect(mine.json.data.cost).toBe(42);
    const defsAnon = await send('GET', '/api/v1/models', undefined, '');
    const productAnon = defsAnon.json.data.items.find((m: { slug: string }) => m.slug === 'product');
    expect(productAnon.fields.map((f: { name: string }) => f.name)).not.toContain('cost');
    const defs = await send('GET', '/api/v1/models');
    const product = defs.json.data.items.find((m: { slug: string }) => m.slug === 'product');
    expect(product.fields.find((f: { name: string }) => f.name === 'kind').optionLabels).toEqual({ a: 'Alpha kind' });
    // Probing a private field through filters is refused, not answered.
    expect((await send('GET', '/api/v1/models/product?cost=42', undefined, '')).status).toBe(400);
    // Bad repeater row and bad select are 422 with per-field details.
    const bad = await send('POST', '/api/v1/models/product', { name: 'bad', kind: 'zzz', lines: [{ qty: 'many' }] });
    expect(bad.status).toBe(422);
    expect(bad.json.error.details.length).toBeGreaterThan(0);
    expect(bad.json.error.details[0]).toHaveProperty('code');
  });

  it('onDelete restrict refuses, then cascade removes pointing records', async () => {
    const refused = await send('DELETE', `/api/v1/models/author/${ids.author}`);
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe('DELETE_RESTRICTED');
    expect((await send('DELETE', `/api/v1/models/book/${ids.book}`)).status).toBe(200);
    expect((await send('DELETE', `/api/v1/models/author/${ids.author}`)).status).toBe(200);
    expect((await send('GET', `/api/v1/models/note/${ids.note}`)).status).toBe(404); // cascaded
  });

  it('cursor paging walks the list once; stale If-Match is 412 and writes nothing', async () => {
    const seen: string[] = [];
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const r = await send('GET', `/api/v1/models/product?limit=2&cursor=${encodeURIComponent(cursor)}`);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      seen.push(...r.json.data.items.map((i: { name: string }) => i.name));
      cursor = r.json.data.pagination.nextCursor ?? '';
      if (!cursor) break;
      expect(r.link).toContain('rel="next"');
    }
    expect(seen.sort()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
    expect((await send('GET', '/api/v1/models/product?cursor=not-a-cursor')).status).toBe(400);
    expect((await send('GET', '/api/v1/models/product?cursor=&sort=name')).status).toBe(400);

    const read = await send('GET', `/api/v1/models/product/${ids.product}`);
    const etag = read.etag!;
    expect(etag).toBeTruthy();
    const ok = await send('PATCH', `/api/v1/models/product/${ids.product}`, { name: 'p0-new' }, admin, { 'If-Match': etag });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    const stale = await send('PATCH', `/api/v1/models/product/${ids.product}`, { name: 'p0-stale' }, admin, { 'If-Match': etag });
    expect(stale.status).toBe(412);
    expect((await send('GET', `/api/v1/models/product/${ids.product}`)).json.data.name).toBe('p0-new');
    // Models list itself revalidates.
    const list = await send('GET', '/api/v1/models');
    expect((await send('GET', '/api/v1/models', undefined, admin, { 'If-None-Match': list.etag! })).status).toBe(304);
  });

  it('webhook registry, 422 validation, and 24h dual-signature rotation', async () => {
    const registry = await send('GET', '/api/v1/webhooks/events');
    expect(registry.status).toBe(200);
    expect(registry.json.data.version).toBe(1);
    const events = registry.json.data.events.map((e: { event: string }) => e.event);
    expect(events).toContain('wp_logout');
    expect(events).toContain('switch_theme');
    expect(registry.json.data.events.find((e: { event: string }) => e.event === 'form_submitted').dataFields)
      .toEqual(['form', 'submissionId']);
    expect((await send('POST', '/api/v1/webhooks', { name: '', url: 'nope', events: [] })).status).toBe(422);

    const { db } = getDatabase();
    const created = await createWebhook(db, {
      name: 'dual', url: 'http://127.0.0.1:9/hook', events: ['wp_logout'], secret: 'old-secret-123',
    }, { allowPrivate: true });
    const rotated = await rotateWebhookSecret(db, created.webhook.id, 'new-secret-456');
    expect(rotated.webhook.previousSecretExpiresAt).toBeTruthy();
    const single = await send('GET', `/api/v1/webhooks/${created.webhook.id}`);
    expect(single.status).toBe(200);
    expect(single.json.data.webhook.previousSecretExpiresAt).toBeTruthy();
    expect(JSON.stringify(single.json)).not.toContain('old-secret-123');

    const [deliveryId] = await dispatchWebhookEvent(db, 'wp_logout', { userId: 'u1' });
    expect(deliveryId).toBeTruthy();
    let captured: Record<string, string> = {};
    let body = '';
    const fetchFn = (async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      captured = init.headers;
      body = init.body;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    await deliverWebhookJob(db, deliveryId!, { fetchFn, allowPrivate: true });
    const ts = captured['X-Mayo-Timestamp']!;
    expect(verifyWebhookSignature('new-secret-456', ts, body, captured['X-Mayo-Signature-256']!)).toBe(true);
    expect(verifyWebhookSignature('old-secret-123', ts, body, captured['X-Mayo-Signature-Previous-256']!)).toBe(true);
    expect(verifyWebhookSignature('old-secret-123', ts, body, captured['X-Mayo-Signature-256']!)).toBe(false);
    // Replay window: an old timestamp never verifies.
    expect(verifyWebhookSignature('new-secret-456', String(Number(ts) - 3600), body, captured['X-Mayo-Signature-256']!)).toBe(false);
  });
});
