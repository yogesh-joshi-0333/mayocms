import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { deliverPaymentHooks, listOrders, resetCheckoutLimits } from '../../src/server/services/payments/payment-service.js';
import { listRecords } from '../../src/server/services/schema/model-service.js';

// The paid shop plugin lives in the private repository: set MAYO_PREMIUM_DIR to its folder to run this.
const dir = process.env.MAYO_PREMIUM_DIR ? join(process.env.MAYO_PREMIUM_DIR, '..', 'plugins', 'mayo-shop') : '';
const SECRET = 'shop-webhook-secret';
const VARS = { RAZORPAY_KEY_ID: 'rzp_test_shop', RAZORPAY_KEY_SECRET: 'k', RAZORPAY_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: '', PAYMENTS_PROVIDER: '' };

describe.skipIf(!dir || !existsSync(dir))('Mayo Shop plugin', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let admin = '';
  let linkCount = 0;
  const linkBodies: Array<Record<string, unknown>> = [];
  const realFetch = globalThis.fetch;
  const prev: Record<string, string | undefined> = {};

  const json = (path: string, body: unknown, method = 'POST') =>
    fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: admin }, body: JSON.stringify(body) });
  /** A browser: keeps its own cookie, submits forms, does not follow redirects. */
  const visitor = () => {
    let jar = '';
    const keep = (res: Response) => {
      const set = res.headers.get('set-cookie');
      if (set) jar = set.split(';')[0]!;
      return res;
    };
    return {
      get: async (path: string) => keep(await fetch(`${baseUrl}${path}`, { headers: jar ? { Cookie: jar } : {}, redirect: 'manual' })),
      post: async (path: string, fields: Record<string, string>) =>
        keep(await fetch(`${baseUrl}${path}`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl, ...(jar ? { Cookie: jar } : {}) }, body: new URLSearchParams(fields).toString() })),
    };
  };
  const records = async (model: string) => (await listRecords(getDatabase(), model, {})).items as Array<Record<string, unknown>>;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-shop-'));
    for (const [k, v] of Object.entries({ ...VARS, MAYO_SITE_DIR: siteDir, DATABASE_PATH: join(siteDir, 'data', 'mayo.db') })) {
      prev[k] = process.env[k];
      process.env[k] = v;
    }
    loadEnvConfig(true);
    resetRateLimiters();
    resetCheckoutLimits();
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).startsWith('https://api.razorpay.com')) return realFetch(input, init);
      linkBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      linkCount += 1;
      return new Response(JSON.stringify({ id: `plink_${linkCount}`, short_url: `https://rzp.io/i/s${linkCount}` }), { status: 200 });
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await json('/api/v1/setup/install', { siteTitle: 'Shop', adminUsername: 'admin', adminEmail: 'a@shop.test', adminPassword: 'Password123' });
    admin = ((await json('/api/v1/auth/login', { email: 'a@shop.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    zip.addLocalFolder(dir, 'mayo-shop');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'mayo-shop.zip');
    const up = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: admin }, body: form });
    expect(up.status, await up.clone().text()).toBe(201);
    const { permissions } = (await import(`file://${join(dir, 'plugin.json').replace(/\\/g, '/')}`, { with: { type: 'json' } })).default as { permissions: string[] };
    const on = await json('/api/v1/plugins/mayo-shop/toggle', { grantedPermissions: permissions });
    expect(on.status, await on.clone().text()).toBe(200);
    for (const p of [
      { name: 'Brass Lamp', handle: 'brass-lamp', price: 499.5, stock: 3, active: true, description: 'Warm light.', image: '/uploads/2026/lamp.webp' },
      { name: 'Hidden', handle: 'hidden', price: 10, active: false },
    ]) {
      const res = await json('/api/v1/models/mayo_shop_product', p);
      expect(res.status, await res.clone().text()).toBe(201);
    }
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('shows only products on sale', async () => {
    const shop = await (await visitor().get('/shop')).text();
    expect(shop).toContain('Brass Lamp');
    expect(shop).toContain('INR 499.50');
    expect(shop).toContain('/uploads/2026/lamp.webp');
    expect(shop).not.toContain('Hidden');
    expect((await visitor().get('/shop/hidden')).status).toBe(404);
  });

  it('keeps a cart per visitor, pays the server price and takes stock once', async () => {
    const buyer = visitor();
    await buyer.get('/shop/brass-lamp');
    const added = await buyer.post('/api/v1/mayo-shop/add', { handle: 'brass-lamp', quantity: '2', price: '1' });
    expect(added.status).toBe(303);
    expect(added.headers.get('location')).toBe('/cart');
    await buyer.post('/api/v1/mayo-shop/add', { handle: 'brass-lamp', quantity: '50' });
    const cart = await (await buyer.get('/cart')).text();
    expect(cart).toContain('INR 1498.50'); // three in stock, whatever was asked
    expect(await (await visitor().get('/cart')).text()).toContain('Your cart is empty');

    await buyer.post('/api/v1/mayo-shop/update', { q_0: '2', h_0: 'brass-lamp' });
    const pay = await buyer.post('/api/v1/mayo-shop/checkout', { email: 'buyer@example.com' });
    expect(await pay.text()).toContain('https://rzp.io/i/s1');
    expect(linkBodies[0]).toMatchObject({ amount: 99900, currency: 'INR' });
    const [payment] = (await listOrders(getDatabase())).items;
    expect((await records('mayo_shop_purchase'))[0]).toMatchObject({ status: 'pending', email: 'buyer@example.com', payment: payment!.id });

    const event = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1', reference_id: payment!.id, amount: 99900, amount_paid: 99900, currency: 'INR' } }, payment: { entity: { id: 'pay_s1', amount: 99900 } } } });
    for (const id of ['evt_shop_1', 'evt_shop_1', 'evt_shop_2']) {
      const res = await fetch(`${baseUrl}/api/v1/payments/webhooks/razorpay`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': id, 'X-Razorpay-Signature': createHmac('sha256', SECRET).update(event).digest('hex') }, body: event });
      expect(res.status).toBe(200);
    }
    for (let i = 0; i < 40 && (await records('mayo_shop_purchase'))[0]!.status !== 'paid'; i++) {
      await deliverPaymentHooks(getDatabase());
      await new Promise((r) => setTimeout(r, 100));
    }
    expect((await records('mayo_shop_purchase'))[0]).toMatchObject({ status: 'paid' });
    // The plugin marks the order paid first and takes the stock right after, so wait for the stock itself.
    const stock = async () => Number((await records('mayo_shop_product')).find((p) => p.handle === 'brass-lamp')!.stock);
    await vi.waitFor(async () => expect(await stock()).toBe(1), { timeout: 10_000, interval: 100 });
    // Repeated webhook events must not take it twice.
    await deliverPaymentHooks(getDatabase());
    expect(await stock()).toBe(1);
    expect(await (await buyer.get('/cart')).text()).toContain('Your cart is empty');
  }, 60_000);
});
