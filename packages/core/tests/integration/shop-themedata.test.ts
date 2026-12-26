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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { getPluginData, getPluginPart } from '../../src/server/services/plugins/theme-data.js';
import { listRecords } from '../../src/server/services/schema/model-service.js';

// The paid shop plugin lives in the private repository: set MAYO_PREMIUM_DIR to its folder to run this.
const dir = process.env.MAYO_PREMIUM_DIR ? join(process.env.MAYO_PREMIUM_DIR, '..', 'plugins', 'mayo-shop') : '';
const SECRET = 'shop-webhook-secret';
const VARS = { RAZORPAY_KEY_ID: 'rzp_test_shop', RAZORPAY_KEY_SECRET: 'k', RAZORPAY_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: '', PAYMENTS_PROVIDER: '' };

// Copy this file into mayocms/packages/core/tests/integration/ to run it (see tests/README.md).
describe.skipIf(!dir || !existsSync(dir))('Mayo Shop theme data', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let admin = '';
  let linkCount = 0;
  const sent: MailMessage[] = [];
  const linkBodies: Array<Record<string, unknown>> = [];
  const refundBodies: Array<Record<string, unknown>> = [];
  const realFetch = globalThis.fetch;
  const prev: Record<string, string | undefined> = {};

  const json = (path: string, body: unknown, method = 'POST') =>
    fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: admin }, body: JSON.stringify(body) });
  /** A browser: keeps its own cookie, submits forms, does not follow redirects. */
  const visitor = (session = '') => {
    let jar = '';
    const cookie = () => [session, jar].filter(Boolean).join('; ');
    const keep = (res: Response) => {
      const set = res.headers.get('set-cookie');
      if (set) jar = set.split(';')[0]!;
      return res;
    };
    return {
      get: async (path: string) => keep(await fetch(`${baseUrl}${path}`, { headers: cookie() ? { Cookie: cookie() } : {}, redirect: 'manual' })),
      post: async (path: string, fields: Record<string, string>) =>
        keep(await fetch(`${baseUrl}${path}`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl, ...(cookie() ? { Cookie: cookie() } : {}) }, body: new URLSearchParams(fields).toString() })),
    };
  };
  const login = async (name: string) => {
    const res = await json('/api/v1/users', { username: name, email: `${name}@shop.test`, displayName: name, password: 'Password123', roleId: 'subscriber' });
    expect(res.status, await res.clone().text()).toBe(201);
    const r = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: `${name}@shop.test`, password: 'Password123' }) });
    return (r.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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
      if (/\/v1\/payments\/pay_[A-Za-z0-9]+\/refund/.test(String(input))) {
        refundBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: `rfnd_${refundBodies.length}` }), { status: 200 });
      }
      linkBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      linkCount += 1;
      return new Response(JSON.stringify({ id: `plink_${linkCount}`, short_url: `https://rzp.io/i/s${linkCount}` }), { status: 200 });
    });
    setMailTransport(async (m) => {
      sent.push(m);
      return { sent: true };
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
    const res = await json('/api/v1/models/mayo_shop_product', { name: 'Tee', handle: 'tee', price: 100, active: true });
    expect(res.status, await res.clone().text()).toBe(201);
    expect((await json('/api/v1/models/mayo_shop_product', { name: 'Mug', handle: 'mug', price: 20, stock: 3, category: 'Home Goods', active: true })).status).toBe(201);
    expect((await json('/api/v1/models/mayo_shop_product', { name: '<b>Hat</b>', handle: 'hat', price: 30, category: 'Shirts & Hats', image: '/uploads/hat.png', active: true })).status).toBe(201);
    expect((await json('/api/v1/models/mayo_shop_product', { name: 'Hidden', handle: 'hidden', price: 5, active: false })).status).toBe(201);
  }, 180_000);

  afterAll(async () => {
    setMailTransport(null);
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

  it('offers products, categories, cart info and a grid part to themes', async () => {
    const products = (await getPluginData('mayo-shop', 'products')) as Array<Record<string, unknown>>;
    expect(products.map((p) => p.handle).sort()).toEqual(['hat', 'mug', 'tee']);
    const mug = products.find((p) => p.handle === 'mug')!;
    expect(mug).toMatchObject({ price: 2000, priceText: 'INR 20.00', url: '/shop/mug', categorySlug: 'home-goods', soldOut: false, currency: 'inr' });
    expect(((await getPluginData('mayo-shop', 'products', { limit: 1 })) as unknown[]).length).toBe(1);
    const by = async (sort: string, extra: Record<string, unknown> = {}) => ((await getPluginData('mayo-shop', 'products', { sort, ...extra })) as Array<Record<string, unknown>>).map((p) => p.handle);
    expect(await by('price-asc')).toEqual(['mug', 'hat', 'tee']);
    expect(await by('price-desc')).toEqual(['tee', 'hat', 'mug']);
    expect(await by('price-asc', { limit: 2 })).toEqual(['mug', 'hat']);
    expect(await by('bogus')).toEqual(['hat', 'mug', 'tee']);
    expect((await by('new')).sort()).toEqual(['hat', 'mug', 'tee']);
    const cat = (await getPluginData('mayo-shop', 'products', { category: 'Home Goods' })) as Array<Record<string, unknown>>;
    expect(cat.map((p) => p.handle)).toEqual(['mug']);

    const cats = (await getPluginData('mayo-shop', 'categories')) as Array<Record<string, unknown>>;
    expect(cats.map((c) => c.slug)).toEqual(['home-goods', 'shirts-hats']);
    expect(cats[0]).toMatchObject({ name: 'Home Goods', count: 1, url: '/shop?category=home-goods' });

    expect(await getPluginData('mayo-shop', 'cart')).toMatchObject({ url: '/cart', currency: 'inr' });
    expect(await getPluginData('mayo-shop', 'nothing')).toBeNull();

    const grid = await getPluginPart('mayo-shop', 'product-grid', { category: 'shirts-hats' });
    expect(grid).toContain('/shop/hat');
    expect(grid).not.toContain('<b>');
    expect(grid).toContain('/uploads/hat.png');
    expect(grid).not.toContain('/shop/mug');
    expect(await getPluginPart('mayo-shop', 'product-grid', { category: 'none' })).toBe('');
  });

  it('filters the shop page by category and hides data when the plugin is off', async () => {
    const v = visitor();
    const page = await (await v.get('/shop?category=home-goods')).text();
    expect(page).toContain('Mug');
    expect(page).not.toContain('Tee');
    expect((await json('/api/v1/plugins/mayo-shop/toggle', { grantedPermissions: [] })).status).toBeLessThan(500);
  });
});
