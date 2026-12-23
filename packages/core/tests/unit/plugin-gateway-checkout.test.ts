import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { createCheckout, getOrder, refundOrder, resetCheckoutLimits } from '../../src/server/services/payments/payment-service.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { registerPaymentGateway, removePaymentGatewaysForPlugin } from '../../src/server/services/payments/gateway-registry.js';

const VARS: Record<string, string> = { STRIPE_SECRET_KEY: '', RAZORPAY_KEY_ID: '', PAYMENTS_PROVIDER: '', PAYMENTS_CURRENCIES: 'usd,eur,inr', SITE_URL: 'https://shop.example.test' };
const prev: Record<string, string | undefined> = {};
let siteDir = '';
const seen: Array<Record<string, unknown>> = [];
let reply: unknown = null;

const order = (extra: Record<string, unknown> = {}) => ({
  gateway: 'demo-pay/demo',
  currency: 'usd',
  items: [{ name: 'Ebook', amount: 1500, quantity: 2 }],
  successPath: '/thanks',
  cancelPath: '/cart',
  ...extra,
});

beforeAll(() => {
  siteDir = mkdtempSync(join(tmpdir(), 'mayo-gw-checkout-'));
  const env = { ...VARS, MAYO_SITE_DIR: siteDir, DATABASE_PATH: join(siteDir, 'mayo.db') };
  for (const [k, v] of Object.entries(env)) {
    prev[k] = process.env[k];
    process.env[k] = v;
  }
  loadEnvConfig(true);
  resetCheckoutLimits();
  registerPaymentGateway('demo-pay', { id: 'demo', name: 'Demo Pay', currencies: ['usd', 'eur'], operations: ['checkout'] }, async (op, payload) => {
    seen.push({ op, ...(payload as Record<string, unknown>) });
    return reply;
  });
});

afterAll(() => {
  removePaymentGatewaysForPlugin('demo-pay');
  closeDatabase();
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  loadEnvConfig(true);
  rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('R2.1 checkout through a plugin gateway', () => {
  it('creates the order, asks the gateway and returns its https url (no Stripe keys needed)', async () => {
    reply = { url: 'https://pay.example/s/1', sessionId: 'sess_1' };
    const res = await createCheckout(getDatabase(), 'shop', order());
    expect(res.url).toBe('https://pay.example/s/1');
    const call = seen.at(-1)!;
    expect(call).toMatchObject({ op: 'checkout', orderId: res.orderId, currency: 'usd', amountTotal: 3000, kind: 'payment' });
    expect(call.successUrl).toBe(`https://shop.example.test/thanks?mayo_order=${res.orderId}`);
    const saved = await getOrder(getDatabase(), res.orderId);
    expect(saved).toMatchObject({ plugin: 'shop', status: 'pending', provider: 'gateway', gateway: 'demo-pay/demo', amountTotal: 3000, providerSessionId: 'demo-pay/demo#sess_1' });
  });

  it('refuses an unknown gateway, a currency the gateway does not take and subscriptions', async () => {
    await expect(createCheckout(getDatabase(), 'shop', order({ gateway: 'nope/demo' }))).rejects.toMatchObject({ code: 'UNKNOWN_GATEWAY' });
    await expect(createCheckout(getDatabase(), 'shop', order({ currency: 'inr' }))).rejects.toMatchObject({ code: 'CURRENCY_NOT_ALLOWED' });
    await expect(createCheckout(getDatabase(), 'shop', order({ kind: 'subscription', recurring: { interval: 'month' } }))).rejects.toMatchObject({ code: 'SUBSCRIPTIONS_NOT_SUPPORTED' });
    await expect(createCheckout(getDatabase(), 'shop', order({ gateway: 'Bad Key' }))).rejects.toMatchObject({ code: 'INVALID_CHECKOUT' });
  });

  it('fails the order when the gateway returns a non-https url or no session id', async () => {
    for (const bad of [{ url: 'http://pay.example/s', sessionId: 's' }, { url: 'javascript:alert(1)', sessionId: 's' }, { url: 'https://pay.example/s' }, null]) {
      reply = bad;
      const before = seen.length;
      await expect(createCheckout(getDatabase(), 'shop', order())).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
      const orderId = String(seen[before]!.orderId);
      expect((await getOrder(getDatabase(), orderId))?.status).toBe('failed');
    }
  });

  it('does not send gateway orders to the Stripe/Razorpay refund path', async () => {
    reply = { url: 'https://pay.example/s/9', sessionId: 'sess_9' };
    const { orderId } = await createCheckout(getDatabase(), 'shop', order());
    const conn = getDatabase();
    await sqlFor(conn).run("UPDATE mayo_payment_orders SET status = 'paid' WHERE id = ?", [orderId]);
    await expect(refundOrder(conn, orderId, undefined, 'admin')).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
  });
});
