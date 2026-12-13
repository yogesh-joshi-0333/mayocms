import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { createCheckout, getOrder, paymentsStatus, refundOrder, resetCheckoutLimits } from '../../src/server/services/payments/payment-service.js';
import { redirectTarget } from '../../src/server/services/plugins/plugin-forms.js';

const SECRET = 'rzp-webhook-secret';
const VARS = { RAZORPAY_KEY_ID: 'rzp_test_abc123', RAZORPAY_KEY_SECRET: 'keysecret', RAZORPAY_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: '', PAYMENTS_PROVIDER: '', SITE_URL: 'https://shop.example.test' };

describe('Razorpay payments', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const realFetch = globalThis.fetch;
  const prev: Record<string, string | undefined> = {};

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-rzp-'));
    const env: Record<string, string> = { ...VARS, MAYO_SITE_DIR: siteDir, DATABASE_PATH: join(siteDir, 'data', 'mayo.db') };
    for (const [k, v] of Object.entries(env)) {
      prev[k] = process.env[k];
      process.env[k] = v;
    }
    loadEnvConfig(true);
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://api.razorpay.com')) return realFetch(input, init);
      calls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown>, headers: init?.headers as Record<string, string> });
      const body = url.endsWith('/refund') ? { id: 'rfnd_1' } : { id: `plink_${calls.length}`, short_url: `https://rzp.io/i/x${calls.length}`, status: 'created' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    resetCheckoutLimits();
    // Until the wizard has run, every API answers 503.
    await realFetch(`${baseUrl}/api/v1/setup/install`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl }, body: JSON.stringify({ siteTitle: "R", adminUsername: "admin", adminEmail: "a@r.test", adminPassword: "Password123" }) });
  });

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

  const checkout = (extra: Record<string, unknown> = {}) =>
    createCheckout(getDatabase(), 'shop', { currency: 'inr', items: [{ name: 'Lamp', amount: 50000, quantity: 2 }], successPath: '/thanks', cancelPath: '/cart', ...extra });
  const send = (event: unknown, id: string, secret = SECRET) => {
    const raw = JSON.stringify(event);
    return fetch(`${baseUrl}/api/v1/payments/webhooks/razorpay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': id, 'X-Razorpay-Signature': createHmac('sha256', secret).update(raw).digest('hex') },
      body: raw,
    });
  };
  const paid = (orderId: string, linkId: string, amount: number) => ({
    event: 'payment_link.paid',
    payload: { payment_link: { entity: { id: linkId, reference_id: orderId, amount, amount_paid: amount, currency: 'INR', status: 'paid' } }, payment: { entity: { id: `pay_${linkId.slice(6)}`, amount, currency: 'INR' } } },
  });
  const order = async (id: string) => (await getOrder(getDatabase(), id))!;

  it('is picked when only its keys are set, and starts a hosted payment link', async () => {
    expect(paymentsStatus()).toEqual({ configured: true, provider: 'razorpay', mode: 'test', webhookConfigured: true });
    const { orderId, url } = await checkout({ customerEmail: 'buyer@example.com' });
    expect(url).toBe('https://rzp.io/i/x1');
    expect(calls[0]!.url).toBe('https://api.razorpay.com/v1/payment_links');
    expect(calls[0]!.headers.Authorization).toBe(`Basic ${Buffer.from('rzp_test_abc123:keysecret').toString('base64')}`);
    expect(calls[0]!.body).toMatchObject({ amount: 100000, currency: 'INR', reference_id: orderId, accept_partial: false, callback_url: `https://shop.example.test/thanks?mayo_order=${orderId}` });
    expect((await order(orderId)).status).toBe('pending');
    expect((await order(orderId)).provider).toBe('razorpay');
  });

  it('refuses subscriptions for now', async () => {
    await expect(checkout({ kind: 'subscription', recurring: { interval: 'month' } })).rejects.toMatchObject({ code: 'SUBSCRIPTIONS_NOT_SUPPORTED' });
  });

  it('marks an order paid only on a correctly signed webhook, once, and only for the right amount', async () => {
    const { orderId } = await checkout();
    const link = (await order(orderId)).providerSessionId!;
    expect((await send(paid(orderId, link, 100000), 'evt_wrong', 'not-the-secret')).status).toBe(400);
    expect((await order(orderId)).status).toBe('pending');
    expect((await send(paid(orderId, link, 100000), 'evt_paid_1')).status).toBe(200);
    expect(await order(orderId)).toMatchObject({ status: 'paid', providerPaymentIntent: `pay_${link.slice(6)}` });
    const again = (await (await send(paid(orderId, link, 100000), 'evt_paid_1')).json()) as { data: { result: string } };
    expect(again.data.result).toBe('duplicate');

    const cheap = await checkout();
    await send(paid(cheap.orderId, (await order(cheap.orderId)).providerSessionId!, 100), 'evt_cheap');
    expect((await order(cheap.orderId)).status).toBe('flagged');

    const other = await checkout();
    await send(paid(other.orderId, 'plink_999', 100000), 'evt_other_link');
    expect((await order(other.orderId)).status).toBe('pending');
  });

  it('expires a link, and records refunds from the webhook and from the admin', async () => {
    const gone = await checkout();
    await send({ event: 'payment_link.expired', payload: { payment_link: { entity: { id: (await order(gone.orderId)).providerSessionId, reference_id: gone.orderId } } } }, 'evt_exp');
    expect((await order(gone.orderId)).status).toBe('expired');

    const { orderId } = await checkout();
    const link = (await order(orderId)).providerSessionId!;
    await send(paid(orderId, link, 100000), 'evt_paid_2');
    const pay = `pay_${link.slice(6)}`;
    await send({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_a', payment_id: pay, amount: 30000 } }, payment: { entity: { id: pay, amount: 100000, amount_refunded: 30000 } } } }, 'evt_ref_1');
    expect(await order(orderId)).toMatchObject({ status: 'partially_refunded', refundedAmount: 30000 });

    await refundOrder(getDatabase(), orderId, undefined, 'admin');
    const refund = calls.at(-1)!;
    expect(refund.url).toBe(`https://api.razorpay.com/v1/payments/${pay}/refund`);
    expect(refund.body.amount).toBe(70000);
    expect(refund.headers['X-Refund-Idempotency']!.length).toBeGreaterThanOrEqual(10);
    expect(await order(orderId)).toMatchObject({ status: 'refunded', refundedAmount: 100000 });
  });

  it("lets a plugin form redirect to Razorpay's checkout and nowhere similar", () => {
    expect(redirectTarget('https://rzp.io/i/abc', '')?.kind).toBe('checkout');
    expect(redirectTarget('https://api.razorpay.com/v1/checkout/x', '')?.kind).toBe('checkout');
    expect(redirectTarget('https://razorpay.com.evil.test/', '')).toBeNull();
    expect(redirectTarget('https://evilrzp.io/', '')).toBeNull();
  });
});
