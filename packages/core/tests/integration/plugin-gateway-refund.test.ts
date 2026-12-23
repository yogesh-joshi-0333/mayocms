import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { createCheckout, getOrder, handleGatewayWebhook, refundOrder, resetCheckoutLimits } from '../../src/server/services/payments/payment-service.js';
import { registerPaymentGateway, removePaymentGatewaysForPlugin } from '../../src/server/services/payments/gateway-registry.js';

const VARS: Record<string, string> = { STRIPE_SECRET_KEY: '', RAZORPAY_KEY_ID: '', PAYMENTS_PROVIDER: '', PAYMENTS_CURRENCIES: 'usd', SITE_URL: 'https://shop.example.test' };

describe('R2.1 refunds through a plugin gateway', () => {
  let siteDir: string;
  const prev: Record<string, string | undefined> = {};
  const refunds: Array<Record<string, unknown>> = [];
  let session = 0;
  let refundReply: unknown = undefined;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-gw-refund-'));
    const env = { ...VARS, MAYO_SITE_DIR: siteDir, DATABASE_PATH: join(siteDir, 'data', 'mayo.db') };
    for (const [k, v] of Object.entries(env)) {
      prev[k] = process.env[k];
      process.env[k] = v;
    }
    loadEnvConfig(true);
    for (const plugin of ['demo-pay', 'norefund-pay']) {
      const operations = plugin === 'demo-pay' ? (['checkout', 'refund', 'webhook'] as const) : (['checkout', 'webhook'] as const);
      registerPaymentGateway(plugin, { id: 'demo', name: 'Demo', currencies: ['usd'], operations: [...operations] }, async (op, payload) => {
        if (op === 'checkout') return { url: 'https://pay.example/s', sessionId: `sess_${++session}` };
        if (op === 'webhook') return JSON.parse((payload as { rawBody: string }).rawBody) as unknown;
        refunds.push(payload as Record<string, unknown>);
        return refundReply ?? { id: `re_${refunds.length}` };
      });
    }
    await runDialectMigrations(getDatabase());
    resetCheckoutLimits();
  });

  afterAll(() => {
    removePaymentGatewaysForPlugin('demo-pay');
    removePaymentGatewaysForPlugin('norefund-pay');
    closeDatabase();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  let evt = 0;
  const paidOrder = async (plugin = 'demo-pay') => {
    const key = `${plugin}/demo`;
    const { orderId } = await createCheckout(getDatabase(), 'shop', { gateway: key, currency: 'usd', items: [{ name: 'Ebook', amount: 1500, quantity: 1 }], successPath: '/thanks', cancelPath: '/cart' });
    const sessionId = String((await getOrder(getDatabase(), orderId))!.providerSessionId).split('#')[1];
    const body = JSON.stringify({ events: [{ id: `evt_${++evt}`, type: 'paid', sessionId, amount: 1500, currency: 'usd' }] });
    await handleGatewayWebhook(getDatabase(), key, { rawBody: Buffer.from(body), headers: {} });
    expect((await getOrder(getDatabase(), orderId))!.status).toBe('paid');
    return { orderId, sessionId };
  };

  it("refunds part, then the rest, through the gateway's refund handler", async () => {
    const { orderId, sessionId } = await paidOrder();
    const partial = await refundOrder(getDatabase(), orderId, 500, 'admin');
    expect(partial.status).toBe('partially_refunded');
    expect(partial.refundedAmount).toBe(500);
    const first = refunds.at(-1)!;
    expect(first).toMatchObject({ sessionId, amount: 500, currency: 'usd', orderId });
    expect(String(first.idempotencyKey)).toMatch(/^mayo-refund-/);
    const full = await refundOrder(getDatabase(), orderId, undefined, 'admin');
    expect(full.status).toBe('refunded');
    expect(refunds.at(-1)).toMatchObject({ sessionId, amount: 1000 });
    await expect(refundOrder(getDatabase(), orderId, 1, 'admin')).rejects.toMatchObject({ code: 'NOT_REFUNDABLE' });
  });

  it('refuses a gateway without a refund handler and changes nothing', async () => {
    const { orderId } = await paidOrder('norefund-pay');
    const before = refunds.length;
    await expect(refundOrder(getDatabase(), orderId, 100, 'admin')).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    expect(refunds.length).toBe(before);
    expect((await getOrder(getDatabase(), orderId))!.status).toBe('paid');
  });

  it('keeps the order paid and releases the lock when the gateway answers badly', async () => {
    const { orderId } = await paidOrder();
    refundReply = { nope: true };
    await expect(refundOrder(getDatabase(), orderId, 100, 'admin')).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    refundReply = undefined;
    expect((await getOrder(getDatabase(), orderId))!.status).toBe('paid');
    // Not stuck behind REFUND_IN_PROGRESS: a retry goes through.
    expect((await refundOrder(getDatabase(), orderId, 100, 'admin')).status).toBe('partially_refunded');
  });
});
