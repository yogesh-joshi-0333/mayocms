import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { createLogicalBackup, restoreLogicalBackup } from '../../src/server/services/db/logical-backup.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { deliverPaymentHooks, resetCheckoutLimits, setPaymentProvider, type CheckoutRequest, type PaymentProvider } from '../../src/server/services/payments/payment-service.js';
import { signStripePayload } from '../../src/server/services/payments/stripe.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';

// P2: Stripe checkout, signed webhooks (one-time, amount-checked), refunds, plugin isolation, subscriptions.

const WH_SECRET = 'whsec_integration_test_secret';
const HOOKS = ['payment_succeeded', 'payment_failed', 'payment_refunded', 'subscription_renewed', 'subscription_canceled', 'subscription_payment_failed'];

const SHOP = `module.exports = { register(ctx) {
  const log = [];
  for (const h of ${JSON.stringify(HOOKS)}) ctx.hooks.on(h, (p) => { log.push([h, p]); });
  const r = ctx.createRouter(); const A = { auth: 'user' };
  r.post('/buy', async (q, s) => { try { s.json(await ctx.payments.checkout(q.body)); } catch (e) { s.status(400).json({ error: e.message }); } }, A);
  r.get('/order/:id', async (q, s) => s.json({ order: await ctx.payments.getOrder(q.params.id) }), A);
  r.post('/refund/:id', async (q, s) => { try { s.json(await ctx.payments.refund(q.params.id, q.body.amount)); } catch (e) { s.status(400).json({ error: e.message }); } }, A);
  r.get('/log', (q, s) => s.json(log), A);
  r.get('/providers', async (q, s) => s.json({ providers: await ctx.payments.listProviders() }), A);
  r.get('/gateways', async (q, s) => s.json({ gateways: await ctx.payments.listGateways() }), A);
  r.get('/currencies', async (q, s) => s.json({ currencies: await ctx.payments.listCurrencies() }), A);
  ctx.mountApiRouter('/', r);
} };`;
const OTHER = `module.exports = { register(ctx) {
  const log = [];
  ctx.hooks.on('payment_succeeded', (p) => { log.push(p); });
  const r = ctx.createRouter(); const A = { auth: 'user' };
  r.get('/order/:id', async (q, s) => s.json({ order: await ctx.payments.getOrder(q.params.id) }), A);
  r.post('/refund/:id', async (q, s) => { try { s.json(await ctx.payments.refund(q.params.id)); } catch (e) { s.status(400).json({ error: e.message }); } }, A);
  r.get('/log', (q, s) => s.json(log), A);
  ctx.mountApiRouter('/', r);
} };`;
const NOPERM = `module.exports = { register(ctx) {
  const r = ctx.createRouter();
  r.post('/buy', async (q, s) => { try { s.json(await ctx.payments.checkout(q.body)); } catch (e) { s.status(400).json({ error: e.message }); } }, { auth: 'user' });
  ctx.mountApiRouter('/', r);
} };`;

describe('payments (Stripe)', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  const cookies: Record<string, string> = {};
  const created: CheckoutRequest[] = [];
  const refunds: Array<{ paymentIntent: string; amount: number }> = [];
  let sessionCounter = 0;
  let slowMs = 0;
  const invoiceLookups: string[] = [];
  const cancelKeys: string[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, wh: process.env.STRIPE_WEBHOOK_SECRET, url: process.env.SITE_URL };

  const provider: PaymentProvider = {
    name: 'fake',
    mode: 'test',
    async createCheckout(req) {
      if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
      created.push(req);
      sessionCounter += 1;
      return { sessionId: `cs_test_${sessionCounter}`, url: `https://checkout.stripe.com/c/pay/cs_test_${sessionCounter}` };
    },
    async refund(req) {
      refunds.push({ paymentIntent: req.paymentIntent, amount: req.amount });
      return { id: `re_${refunds.length}` };
    },
    async cancelSubscription(req) {
      cancelKeys.push(req.idempotencyKey);
    },
    async invoicePaymentIntent(invoiceId) {
      invoiceLookups.push(invoiceId);
      return 'pi_looked_up';
    },
  };

  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookies[who] ?? '' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const login = async (who: string, email: string, password: string) => {
    cookies[who] = ((await send('nobody', 'POST', '/api/v1/auth/login', { email, password })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const install = (slug: string, perms: string[], code: string) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions: perms })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${base}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: base, Cookie: cookies.admin ?? '' }, body: form });
  };
  const activate = (slug: string, perms: string[]) => send('admin', 'POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: perms });

  /** Posts a Stripe event the way Stripe does: raw JSON body + signature header. */
  const webhook = async (event: Record<string, unknown>, opts: { secret?: string; timestamp?: number; header?: string | null } = {}) => {
    const raw = JSON.stringify(event);
    const header = opts.header === null ? undefined : (opts.header ?? signStripePayload(raw, opts.secret ?? WH_SECRET, opts.timestamp ?? Math.floor(Date.now() / 1000)));
    const res = await fetch(`${base}/api/v1/payments/webhooks/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(header ? { 'Stripe-Signature': header } : {}) }, body: raw });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as { result?: string } };
  };
  const pluginLog = async (who: string, slug: string) => {
    await new Promise((r) => setTimeout(r, 150)); // hooks are delivered after the response
    return (await (await send(who, 'GET', `/api/v1/${slug}/log`)).json()) as unknown[];
  };
  const order = async (id: string) => ((await (await send('admin', 'GET', `/api/v1/payments/orders/${id}`)).json()) as { data: { order: Record<string, unknown> } }).data.order;
  const buy = async (body: unknown, who = 'admin', slug = 'shop') => {
    resetCheckoutLimits();
    const res = await send(who, 'POST', `/api/v1/${slug}/buy`, body);
    return { status: res.status, json: (await res.json()) as { orderId?: string; url?: string; error?: string } };
  };
  const session = (o: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id: String(o.providerSessionId),
    client_reference_id: String(o.id),
    payment_status: 'paid',
    amount_total: Number(o.amountTotal),
    currency: String(o.currency),
    mode: String(o.kind),
    payment_intent: `pi_${String(o.id).slice(0, 8)}`,
    ...extra,
  });
  let evt = 0;
  const event = (type: string, object: Record<string, unknown>, livemode = false) => ({ id: `evt_test_${++evt}`, type, livemode, data: { object } });
  const items = [{ name: 'Blue shirt', amount: 1000, quantity: 2 }];
  const paths = { successPath: '/thanks', cancelPath: '/cart' };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-payments-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.STRIPE_WEBHOOK_SECRET = WH_SECRET;
    process.env.SITE_URL = 'https://shop.example.test';
    loadEnvConfig(true);
    setPaymentProvider(provider);
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('nobody', 'POST', '/api/v1/setup/install', { siteTitle: 'Pay', adminUsername: 'admin', adminEmail: 'a@pay.test', adminPassword: 'Password123' });
    await login('admin', 'a@pay.test', 'Password123');
    expect((await send('admin', 'POST', '/api/v1/users', { username: 'writer', email: 'w@pay.test', displayName: 'Writer', password: 'Password123!', roleId: 'author' })).status).toBe(201);
    await login('author', 'w@pay.test', 'Password123!');
    const shopPerms = ['rest:register', 'payments:checkout', 'payments:refund', ...HOOKS.map((h) => `hooks:${h}`)];
    expect((await install('shop', shopPerms, SHOP)).status).toBe(201);
    expect((await activate('shop', shopPerms)).status).toBe(200);
    const otherPerms = ['rest:register', 'payments:checkout', 'payments:refund', 'hooks:payment_succeeded'];
    expect((await install('other', otherPerms, OTHER)).status).toBe(201);
    expect((await activate('other', otherPerms)).status).toBe(200);
    expect((await install('noperm', ['rest:register'], NOPERM)).status).toBe(201);
    expect((await activate('noperm', ['rest:register'])).status).toBe(200);
  });

  afterAll(async () => {
    setPaymentProvider(null);
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    for (const [key, value] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['STRIPE_WEBHOOK_SECRET', prev.wh], ['SITE_URL', prev.url]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('checkout needs the permission and refuses bad input: prices, currencies, off-site return paths', async () => {
    expect((await buy({ items, currency: 'usd', ...paths }, 'admin', 'noperm')).json.error).toContain('lacks permission');
    const bad: Array<[string, Record<string, unknown>]> = [
      ['negative price', { items: [{ name: 'x', amount: -5, quantity: 1 }] }],
      ['zero price', { items: [{ name: 'x', amount: 0, quantity: 1 }] }],
      ['fraction', { items: [{ name: 'x', amount: 10.5, quantity: 1 }] }],
      ['no items', { items: [] }],
      ['too large', { items: [{ name: 'x', amount: 99_999_999, quantity: 5 }] }],
      ['currency not enabled', { currency: 'xxx' }],
      ['absolute success URL', { successPath: 'https://evil.test/steal' }],
      ['protocol-relative success URL', { successPath: '//evil.test/steal' }],
      ['javascript URL', { cancelPath: 'javascript:alert(1)' }],
      ['subscription without interval', { kind: 'subscription' }],
      ['unknown field', { price: 1 }],
    ];
    for (const [label, patch] of bad) {
      const r = await buy({ items, currency: 'usd', ...paths, ...patch });
      expect(r.status, label).toBe(400);
      expect(r.json.orderId, label).toBeUndefined();
    }
    expect(created).toHaveLength(0);
  });

  it('a valid checkout stores the order on the server and sends only same-site return URLs to Stripe', async () => {
    const r = await buy({ reference: 'cart-1', items, currency: 'USD', userId: 'ignored-unknown-user', ...paths, metadata: { cart: 'c1' } });
    expect(r.status).toBe(200);
    expect(r.json.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const o = await order(r.json.orderId!);
    expect(o).toMatchObject({ status: 'pending', plugin: 'shop', amountTotal: 2000, currency: 'usd', kind: 'payment', reference: 'cart-1', livemode: false });
    const sent = created.at(-1)!;
    expect(sent.items).toEqual([{ name: 'Blue shirt', amount: 1000, quantity: 2 }]);
    expect(sent.successUrl).toBe(`https://shop.example.test/thanks?mayo_order=${r.json.orderId}`);
    expect(sent.cancelUrl).toBe(`https://shop.example.test/cart?mayo_order=${r.json.orderId}`);
  });

  it('the webhook rejects missing, wrong, tampered and replayed signatures', async () => {
    const r = await buy({ items, currency: 'usd', ...paths });
    const o = await order(r.json.orderId!);
    const ev = event('checkout.session.completed', session(o));
    expect((await webhook(ev, { header: null })).status).toBe(400);
    expect((await webhook(ev, { secret: 'whsec_wrong' })).status).toBe(400);
    expect((await webhook(ev, { timestamp: Math.floor(Date.now() / 1000) - 3_600 })).status).toBe(400);
    const raw = JSON.stringify(ev);
    const header = signStripePayload(raw, WH_SECRET, Math.floor(Date.now() / 1000));
    const tampered = await fetch(`${base}/api/v1/payments/webhooks/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': header }, body: raw.replace('"paid"', '"paid" ') });
    expect(tampered.status).toBe(400);
    expect((await order(r.json.orderId!)).status).toBe('pending'); // nothing was fulfilled
  });

  it('a signed event fulfils the order once; a redelivery changes nothing; only the owning plugin is told', async () => {
    const before = ((await pluginLog('admin', 'shop')) as unknown[][]).filter((e) => e[0] === 'payment_succeeded').length;
    const r = await buy({ reference: 'cart-2', items, currency: 'usd', ...paths });
    const o = await order(r.json.orderId!);
    const ev = event('checkout.session.completed', session(o));
    expect(await webhook(ev)).toMatchObject({ status: 200, json: { result: 'processed' } });
    expect(await webhook(ev)).toMatchObject({ status: 200, json: { result: 'duplicate' } });
    // a different event id for the same payment (Stripe also sends async_payment_succeeded) cannot pay twice
    await webhook(event('checkout.session.async_payment_succeeded', session(o)));
    expect((await order(r.json.orderId!)).status).toBe('paid');
    const log = (await pluginLog('admin', 'shop')) as Array<[string, Record<string, unknown>]>;
    const paid = log.filter((e) => e[0] === 'payment_succeeded');
    expect(paid.length - before).toBe(1);
    expect(paid.at(-1)![1]).toMatchObject({ orderId: r.json.orderId, reference: 'cart-2', amountTotal: 2000, currency: 'usd' });
    expect(JSON.stringify(paid.at(-1)![1])).not.toMatch(/pi_|cs_test|@/);
    expect(await pluginLog('admin', 'other')).toEqual([]); // another plugin never hears about shop's orders
  });

  it('refuses to fulfil when the paid amount, currency or mode differs, or the order is unknown', async () => {
    const wrongAmount = await buy({ items, currency: 'usd', ...paths });
    const o1 = await order(wrongAmount.json.orderId!);
    await webhook(event('checkout.session.completed', session(o1, { amount_total: 1 })));
    expect((await order(wrongAmount.json.orderId!)).status).toBe('flagged');

    const wrongCurrency = await buy({ items, currency: 'eur', ...paths });
    const o2 = await order(wrongCurrency.json.orderId!);
    await webhook(event('checkout.session.completed', session(o2, { currency: 'usd' })));
    expect((await order(wrongCurrency.json.orderId!)).status).toBe('flagged');

    const liveEvent = await buy({ items, currency: 'usd', ...paths });
    const o3 = await order(liveEvent.json.orderId!);
    await webhook(event('checkout.session.completed', session(o3), true)); // a live event while the key is test mode
    expect((await order(liveEvent.json.orderId!)).status).toBe('pending');

    const unpaid = await buy({ items, currency: 'usd', ...paths });
    const o4 = await order(unpaid.json.orderId!);
    await webhook(event('checkout.session.completed', session(o4, { payment_status: 'unpaid' })));
    expect((await order(unpaid.json.orderId!)).status).toBe('pending'); // waits for async payment

    const unknown = await webhook(event('checkout.session.completed', session(o4, { client_reference_id: 'no-such-order' })));
    expect(unknown.status).toBe(200);
    const log = ((await pluginLog('admin', 'shop')) as Array<[string, { orderId: string }]>).filter((e) => e[0] === 'payment_succeeded').map((e) => e[1].orderId);
    for (const id of [wrongAmount, wrongCurrency, liveEvent, unpaid]) expect(log).not.toContain(id.json.orderId);
  });

  it('a Stripe event cannot settle an order that another provider made', async () => {
    const r = await buy({ items, currency: 'usd', ...paths });
    const o = await order(r.json.orderId!);
    // An order of another provider that has no stored session yet.
    await sqlFor(getDatabase()).run("UPDATE mayo_payment_orders SET provider = 'razorpay', provider_session_id = NULL WHERE id = ?", [r.json.orderId!]);
    await webhook(event('checkout.session.completed', session(o)));
    expect((await order(r.json.orderId!)).status).toBe('pending');
    await webhook(event('checkout.session.expired', session(o)));
    expect((await order(r.json.orderId!)).status).toBe('pending');
  });

  it('a failed refund lifts only its own reservation, not one that another refund took after it ran out', async () => {
    const r = await buy({ items, currency: 'usd', ...paths });
    const o = await order(r.json.orderId!);
    await webhook(event('checkout.session.completed', session(o)));
    const real = provider.refund;
    provider.refund = async () => {
      // Our reservation ran out and a second refund took the charge while this request was waiting for the provider.
      await sqlFor(getDatabase()).run('UPDATE mayo_payment_charges SET locked_until = 99999999999999 WHERE order_id = ?', [r.json.orderId!]);
      throw new Error('provider down');
    };
    try {
      expect((await send('admin', 'POST', `/api/v1/payments/orders/${r.json.orderId}/refund`, { amount: 100 })).status).toBeGreaterThanOrEqual(400);
    } finally {
      provider.refund = real;
    }
    const [charge] = await sqlFor(getDatabase()).all('SELECT locked_until FROM mayo_payment_charges WHERE order_id = ?', [r.json.orderId!]);
    expect(Number(charge!.locked_until)).toBe(99999999999999);
    await sqlFor(getDatabase()).run('UPDATE mayo_payment_charges SET locked_until = 0 WHERE order_id = ?', [r.json.orderId!]);
  });

  it('expired and failed checkouts close the order and tell the plugin', async () => {
    const r = await buy({ items, currency: 'usd', ...paths });
    const o = await order(r.json.orderId!);
    await webhook(event('checkout.session.expired', { id: o.providerSessionId, client_reference_id: o.id }));
    expect((await order(r.json.orderId!)).status).toBe('expired');
    // a late success event cannot revive an expired order
    await webhook(event('checkout.session.completed', session(o)));
    expect((await order(r.json.orderId!)).status).toBe('expired');
  });

  it('refunds: admin only, limited to what is left, synced from Stripe, owning plugin only', async () => {
    const r = await buy({ reference: 'cart-r', items, currency: 'usd', ...paths });
    const id = r.json.orderId!;
    expect((await send('admin', 'POST', `/api/v1/payments/orders/${id}/refund`, {})).status).toBe(409); // not paid yet
    const o = await order(id);
    await webhook(event('checkout.session.completed', session(o)));

    expect((await send('author', 'POST', `/api/v1/payments/orders/${id}/refund`, { amount: 100 })).status).toBe(403);
    expect((await send('nobody', 'GET', '/api/v1/payments/orders')).status).toBe(401);
    expect((await send('admin', 'POST', `/api/v1/payments/orders/${id}/refund`, { amount: 5_000 })).status).toBe(400);
    expect((await send('admin', 'POST', `/api/v1/payments/orders/${id}/refund`, { amount: -1 })).status).toBe(400);

    const part = await send('admin', 'POST', `/api/v1/payments/orders/${id}/refund`, { amount: 500 });
    expect(part.status).toBe(200);
    expect(refunds.at(-1)).toMatchObject({ amount: 500 });
    expect(await order(id)).toMatchObject({ status: 'partially_refunded', refundedAmount: 500 });
    // Stripe's own refund event (e.g. from its dashboard) sets the exact total
    await webhook(event('charge.refunded', { payment_intent: o.providerPaymentIntent ?? `pi_${id.slice(0, 8)}`, amount_refunded: 2000 }));
    expect(await order(id)).toMatchObject({ status: 'refunded', refundedAmount: 2000 });
    expect((await send('admin', 'POST', `/api/v1/payments/orders/${id}/refund`, {})).status).toBe(409);
  });

  it('GET /payments/status: payments:manage only, says the gateway and mode, never a key', async () => {
    expect((await send('nobody', 'GET', '/api/v1/payments/status')).status).toBe(401);
    expect((await send('author', 'GET', '/api/v1/payments/status')).status).toBe(403);
    const res = await send('admin', 'GET', '/api/v1/payments/status');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toEqual({ configured: true, provider: 'fake', mode: 'test', webhookConfigured: true });
  });

  it('answers 400 for an unknown order status filter instead of listing every order', async () => {
    const bogus = await send('admin', 'GET', '/api/v1/payments/orders?status=bogus');
    expect(bogus.status).toBe(400);
    expect(((await bogus.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    expect((await send('admin', 'GET', '/api/v1/payments/orders?status=paid')).status).toBe(200);
    expect((await send('admin', 'GET', '/api/v1/payments/orders')).status).toBe(200);
  });

  it('provider choice: unconfigured built-in is a 400 and listProviders reports only configured, no secrets', async () => {
    const bad = await buy({ items, currency: 'usd', provider: 'razorpay', ...paths });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/not configured/);
    const unknown = await buy({ items, currency: 'usd', provider: 'paypal', ...paths });
    expect(unknown.status).toBe(400);
    const res = await send('admin', 'GET', '/api/v1/shop/providers');
    expect(((await res.json()) as { providers: unknown }).providers).toEqual([{ name: 'fake', mode: 'test' }]);
  });

  it('listGateways returns an array of plain gateway summaries', async () => {
    const res = await send('admin', 'GET', '/api/v1/shop/gateways');
    expect(res.status).toBe(200);
    expect(Array.isArray(((await res.json()) as { gateways: unknown }).gateways)).toBe(true);
  });

  it('listCurrencies returns exactly the currencies a checkout accepts', async () => {
    const res = await send('admin', 'GET', '/api/v1/shop/currencies');
    const { currencies } = (await res.json()) as { currencies: string[] };
    expect(currencies).toContain('usd');
    expect(currencies.every((c) => /^[a-z]{3}$/.test(c))).toBe(true);
    expect(currencies).not.toContain('chf');
    const refused = await buy({ items, currency: 'chf', ...paths });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toMatch(/not enabled/);
  });

  it('plugins see only their own orders, without email or Stripe ids', async () => {
    const r = await buy({ items, currency: 'usd', customerEmail: 'buyer@example.test', ...paths });
    const id = r.json.orderId!;
    const mine = ((await (await send('admin', 'GET', `/api/v1/shop/order/${id}`)).json()) as { order: Record<string, unknown> }).order;
    expect(mine.id).toBe(id);
    expect(JSON.stringify(mine)).not.toMatch(/buyer@example|cs_test|providerSession|customerEmail/);
    expect(((await (await send('admin', 'GET', `/api/v1/other/order/${id}`)).json()) as { order: unknown }).order).toBeNull();
    const o = await order(id);
    expect(o.customerEmail).toBe('buyer@example.test'); // the admin screen has it
    await webhook(event('checkout.session.completed', session(o)));
    const steal = await send('admin', 'POST', `/api/v1/other/refund/${id}`, {});
    expect(steal.status).toBe(400);
    expect(refunds.every((x) => x.paymentIntent !== `pi_${id.slice(0, 8)}`)).toBe(true);
  });

  it('subscriptions: recurring checkout, first payment, renewals and cancellation reach the plugin', async () => {
    const r = await buy({ kind: 'subscription', recurring: { interval: 'month' }, items: [{ name: 'Gold plan', amount: 900, quantity: 1 }], currency: 'usd', ...paths });
    expect(r.status).toBe(200);
    expect(created.at(-1)).toMatchObject({ kind: 'subscription', recurringInterval: 'month' });
    const o = await order(r.json.orderId!);
    // As real Stripe: a subscription checkout carries no PaymentIntent; the invoice does.
    await webhook(event('checkout.session.completed', session(o, { subscription: 'sub_123', customer: 'cus_1', payment_intent: null })));
    expect(await order(r.json.orderId!)).toMatchObject({ status: 'paid', subscriptionStatus: 'active' });
    await webhook(event('invoice.paid', { subscription: 'sub_123', billing_reason: 'subscription_create', amount_paid: 900, currency: 'usd' }));
    await webhook(event('invoice.paid', { parent: { subscription_details: { subscription: 'sub_123' } }, billing_reason: 'subscription_cycle', amount_paid: 900, currency: 'usd' }));
    await webhook(event('invoice.payment_failed', { subscription: 'sub_123' }));
    // Cancelling ends it at the period end: the status stays active, so the order has to say it is ending.
    const cancel = await send('admin', 'POST', `/api/v1/payments/orders/${r.json.orderId}/cancel-subscription`, {});
    expect(cancel.status).toBe(200);
    expect(await order(r.json.orderId!)).toMatchObject({ subscriptionStatus: 'active', cancelAtPeriodEnd: true });
    // Resumed in Stripe, then cancelled there with only a date set (flexible billing).
    await webhook(event('customer.subscription.updated', { id: 'sub_123', status: 'active', cancel_at_period_end: false, cancel_at: null }));
    expect(await order(r.json.orderId!)).toMatchObject({ cancelAtPeriodEnd: false });
    await webhook(event('customer.subscription.updated', { id: 'sub_123', status: 'active', cancel_at_period_end: false, cancel_at: 1799753963, items: { data: [{ current_period_end: 1799753963 }] } }));
    expect(await order(r.json.orderId!)).toMatchObject({ cancelAtPeriodEnd: true });
    // A date many periods away is not "ending": the admin must still be able to cancel.
    await webhook(event('customer.subscription.updated', { id: 'sub_123', status: 'active', cancel_at_period_end: false, cancel_at: 1830000000, items: { data: [{ current_period_end: 1799753963 }] } }));
    expect(await order(r.json.orderId!)).toMatchObject({ cancelAtPeriodEnd: false });
    // Cancelling again must reach Stripe: a reused idempotency key only replays the first answer.
    await send('admin', 'POST', `/api/v1/payments/orders/${r.json.orderId}/cancel-subscription`, {});
    expect(new Set(cancelKeys.slice(-2)).size).toBe(2);
    await webhook(event('customer.subscription.deleted', { id: 'sub_123', status: 'canceled' }));
    expect(await order(r.json.orderId!)).toMatchObject({ subscriptionStatus: 'canceled' });
    const hooks = ((await pluginLog('admin', 'shop')) as Array<[string, { orderId: string }]>).filter((e) => e[1].orderId === r.json.orderId).map((e) => e[0]);
    expect(hooks).toEqual(['payment_succeeded', 'subscription_renewed', 'subscription_payment_failed', 'subscription_canceled']);
  });

  const paidOrder = async (extraBody: Record<string, unknown> = {}) => {
    const r = await buy({ items, currency: 'usd', ...paths, ...extraBody });
    const o = await order(r.json.orderId!);
    return { id: r.json.orderId!, o };
  };

  it('a database failure is not acknowledged: nothing is recorded and the retry processes the event', async () => {
    const { id, o } = await paidOrder();
    // Breaking the events table makes the insert fail on every database.
    const sql = sqlFor(getDatabase());
    await sql.run('ALTER TABLE mayo_payment_events RENAME TO mayo_payment_events_off');
    const ev = event('checkout.session.completed', session(o));
    expect((await webhook(ev)).status).toBe(500);
    expect((await order(id)).status).toBe('pending');
    await sql.run('ALTER TABLE mayo_payment_events_off RENAME TO mayo_payment_events');
    expect(await webhook(ev)).toMatchObject({ status: 200, json: { result: 'processed' } });
    expect((await order(id)).status).toBe('paid');
  });

  it('a payment hook waits for the plugin: paid while it is off, delivered once when it is back', async () => {
    const { id, o } = await paidOrder({ reference: 'cart-offline' });
    expect((await send('admin', 'POST', '/api/v1/plugins/shop/toggle', {})).status).toBe(200);
    expect((await webhook(event('checkout.session.completed', session(o)))).status).toBe(200);
    await new Promise((r) => setTimeout(r, 150));
    expect((await order(id)).status).toBe('paid');
    const shopPerms = ['rest:register', 'payments:checkout', 'payments:refund', ...HOOKS.map((h) => `hooks:${h}`)];
    expect((await activate('shop', shopPerms)).status).toBe(200);
    const later = Date.now() + 2 * 3_600_000;
    await deliverPaymentHooks(getDatabase(), later);
    await deliverPaymentHooks(getDatabase(), later + 3_600_000);
    const got = ((await pluginLog('admin', 'shop')) as Array<[string, { orderId: string; eventId: string }]>).filter((e) => e[1].orderId === id);
    expect(got.map((e) => e[0])).toEqual(['payment_succeeded']);
    expect(got[0]![1].eventId).toBeTruthy();
  });

  it('a refund that arrives before the payment is recorded is kept and applied, after delivery, in order', async () => {
    const { id, o } = await paidOrder();
    const refund = event('charge.refunded', { payment_intent: `pi_${id.slice(0, 8)}`, amount_refunded: 2000, metadata: { order_id: id } });
    expect((await webhook(refund)).status).toBe(200);
    expect((await order(id)).status).toBe('pending');
    await webhook(event('checkout.session.completed', session(o)));
    expect(await order(id)).toMatchObject({ status: 'refunded', refundedAmount: 2000 });
    const got = ((await pluginLog('admin', 'shop')) as Array<[string, { orderId: string }]>).filter((e) => e[1].orderId === id).map((e) => e[0]);
    expect(got).toEqual(['payment_succeeded', 'payment_refunded']);
  });

  it('subscription payments can be refunded, using the invoice (or Stripe) to find the charge', async () => {
    const r = await buy({ kind: 'subscription', recurring: { interval: 'month' }, items: [{ name: 'Gold', amount: 900, quantity: 1 }], currency: 'usd', ...paths });
    const o = await order(r.json.orderId!);
    await webhook(event('checkout.session.completed', session(o, { subscription: 'sub_refund', payment_intent: null })));
    // newer API shape: the invoice has no payment_intent, so it is looked up
    await webhook(event('invoice.paid', { id: 'in_first', parent: { subscription_details: { subscription: 'sub_refund', metadata: { order_id: o.id } } }, billing_reason: 'subscription_create', amount_paid: 900, currency: 'usd' }));
    expect(invoiceLookups).toContain('in_first');
    await webhook(event('invoice.paid', { id: 'in_second', subscription: 'sub_refund', payment_intent: 'pi_renewal', billing_reason: 'subscription_cycle', amount_paid: 900, currency: 'usd' }));
    const res = await send('admin', 'POST', `/api/v1/payments/orders/${r.json.orderId}/refund`, {});
    expect(res.status).toBe(200);
    expect(refunds.at(-1)).toMatchObject({ amount: 900 });
    expect(['pi_renewal', 'pi_looked_up']).toContain(refunds.at(-1)!.paymentIntent);
    expect(await order(r.json.orderId!)).toMatchObject({ status: 'partially_refunded', refundedAmount: 900 });
  });

  it('a late or older subscription update never revives a cancelled subscription', async () => {
    const r = await buy({ kind: 'subscription', recurring: { interval: 'month' }, items: [{ name: 'Gold', amount: 900, quantity: 1 }], currency: 'usd', ...paths });
    const o = await order(r.json.orderId!);
    await webhook(event('checkout.session.completed', session(o, { subscription: 'sub_order', payment_intent: null })));
    await webhook({ ...event('customer.subscription.updated', { id: 'sub_order', status: 'past_due' }), created: 2000 });
    await webhook({ ...event('customer.subscription.updated', { id: 'sub_order', status: 'active' }), created: 1000 });
    expect(await order(r.json.orderId!)).toMatchObject({ subscriptionStatus: 'past_due' });
    await webhook({ ...event('customer.subscription.deleted', { id: 'sub_order' }), created: 3000 });
    await webhook({ ...event('customer.subscription.updated', { id: 'sub_order', status: 'active' }), created: 4000 });
    expect(await order(r.json.orderId!)).toMatchObject({ subscriptionStatus: 'canceled' });
  });

  it('fills in an account email only for the signed-in visitor, never for a user id a caller chooses', async () => {
    const me = ((await (await send('admin', 'GET', '/api/v1/auth/me')).json()) as { data: { user: { id: string } } }).data.user.id;
    await buy({ items, currency: 'usd', userId: me, ...paths });
    expect(created.at(-1)!.customerEmail).toBe('a@pay.test');
    await buy({ items, currency: 'usd', userId: me, ...paths }, 'author');
    expect(created.at(-1)!.customerEmail).toBeUndefined();
  });

  it('a slow payment provider does not get the plugin killed', async () => {
    slowMs = 1_800;
    const r = await buy({ items, currency: 'usd', ...paths });
    slowMs = 0;
    expect(r.status).toBe(200);
    expect(r.json.url).toMatch(/checkout\.stripe\.com/);
    expect((await send('admin', 'GET', '/api/v1/shop/log')).status).toBe(200);
  });

  it('limits checkouts per visitor, so one visitor cannot use up the shop', async () => {
    resetCheckoutLimits();
    const hit = async (who: string) => (await send(who, 'POST', '/api/v1/shop/buy', { items, currency: 'usd', ...paths })).status;
    const results: number[] = [];
    for (let i = 0; i < 22; i++) results.push(await hit('author'));
    expect(results.filter((s) => s === 200)).toHaveLength(20);
    expect(await hit('admin')).toBe(200);
  });

  it('refuses to take money when Stripe is not configured', async () => {
    setPaymentProvider(null);
    const res = await buy({ items, currency: 'usd', ...paths });
    expect(res.status).toBe(400);
    expect(res.json.error).toMatch(/not set up/);
    setPaymentProvider(provider);
  });

  it('orders survive a logical backup and restore (PostgreSQL/MySQL backups and db:switch use the same table list)', async () => {
    const r = await buy({ reference: 'cart-backup', items, currency: 'usd', ...paths });
    const conn = getDatabase();
    const backup = await createLogicalBackup(conn);
    await sqlFor(conn).run('DELETE FROM mayo_payment_orders');
    expect((await send('admin', 'GET', `/api/v1/payments/orders/${r.json.orderId}`)).status).toBe(404);
    await restoreLogicalBackup(getDatabase(), { fileName: backup.fileName });
    expect(await order(r.json.orderId!)).toMatchObject({ reference: 'cart-backup', amountTotal: 2000 });
  });
});
