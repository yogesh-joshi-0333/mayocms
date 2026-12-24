import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { createCheckout, paymentDeliveryTick, resetCheckoutLimits, startPaymentDelivery } from '../../src/server/services/payments/payment-service.js';
import { registerPaymentGateway, removePaymentGatewaysForPlugin } from '../../src/server/services/payments/gateway-registry.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

// Scan C6: the retry timer skipped every round when the site had no Stripe/Razorpay keys, so a
// site that only takes payments through a plugin gateway never retried a failed payment hook.
const VARS: Record<string, string> = { STRIPE_SECRET_KEY: '', RAZORPAY_KEY_ID: '', PAYMENTS_PROVIDER: '', PAYMENTS_CURRENCIES: 'usd' };

describe('scan C6: payment hooks are retried on a site that only uses a plugin gateway', () => {
  let siteDir: string;
  const prev: Record<string, string | undefined> = {};

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-gw-retry-'));
    const env = { ...VARS, MAYO_SITE_DIR: siteDir, DATABASE_PATH: join(siteDir, 'data', 'mayo.db') };
    for (const [k, v] of Object.entries(env)) {
      prev[k] = process.env[k];
      process.env[k] = v;
    }
    loadEnvConfig(true);
    await runDialectMigrations(getDatabase());
    resetCheckoutLimits();
  });

  afterEach(() => {
    vi.useRealTimers();
    removePaymentGatewaysForPlugin('demo-pay');
    pluginEngine.removeAllForPlugin('retry-shop');
  });

  afterAll(() => {
    closeDatabase();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A paid gateway order whose payment_succeeded hook is still waiting in the outbox. */
  const waitingHook = async (): Promise<string> => {
    registerPaymentGateway('demo-pay', { id: 'demo', name: 'Demo', currencies: ['usd'], operations: ['checkout'] }, async () => ({ url: 'https://pay.example/s', sessionId: `s_${Date.now()}_${Math.random()}` }));
    const { orderId } = await createCheckout(getDatabase(), 'retry-shop', { gateway: 'demo-pay/demo', currency: 'usd', items: [{ name: 'Ebook', amount: 900, quantity: 1 }], successPath: '/thanks', cancelPath: '/cart' });
    await sqlFor(getDatabase()).run(
      "INSERT INTO mayo_payment_outbox (id, order_id, plugin, hook, payload, attempts, next_attempt_at, created_at) VALUES (?, ?, 'retry-shop', 'payment_succeeded', ?, 1, 0, ?)",
      [`ev-${orderId}`, orderId, JSON.stringify({ orderId }), new Date().toISOString()]
    );
    return orderId;
  };

  it('the 30 s timer delivers the waiting hook without any Stripe or Razorpay keys', async () => {
    const orderId = await waitingHook();
    const got: string[] = [];
    pluginEngine.hooks.on('payment_succeeded', (p: { orderId: string }) => void got.push(p.orderId), 10, 'retry-shop');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stop = startPaymentDelivery(() => getDatabase());
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      for (let i = 0; i < 50 && got.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    } finally {
      stop();
    }
    expect(got).toEqual([orderId]);
    const [row] = await sqlFor(getDatabase()).all('SELECT delivered_at FROM mayo_payment_outbox WHERE id = ?', [`ev-${orderId}`]);
    expect(row?.delivered_at).toBeTruthy();
  });

  it('does nothing on a site with no keys and no gateway (as before)', async () => {
    expect(await paymentDeliveryTick(getDatabase())).toBe(false);
  });
});
