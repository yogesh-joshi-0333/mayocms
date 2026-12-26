import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { createCheckout, getOrder, resetCheckoutLimits } from '../../src/server/services/payments/payment-service.js';
import { registerPaymentGateway, removePaymentGatewaysForPlugin } from '../../src/server/services/payments/gateway-registry.js';

const VARS: Record<string, string> = { STRIPE_SECRET_KEY: '', RAZORPAY_KEY_ID: '', PAYMENTS_PROVIDER: '', PAYMENTS_CURRENCIES: 'usd', SITE_URL: 'https://shop.example.test' };
const SIG = 'good-signature';

describe('R2.1 plugin gateway webhooks', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev: Record<string, string | undefined> = {};
  const received: Array<{ rawBody: string; headers: Record<string, string> }> = [];
  let session = 0;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-gw-webhook-'));
    const env = { ...VARS, MAYO_SITE_DIR: siteDir, DATABASE_PATH: join(siteDir, 'data', 'mayo.db') };
    for (const [k, v] of Object.entries(env)) {
      prev[k] = process.env[k];
      process.env[k] = v;
    }
    loadEnvConfig(true);
    // A gateway that trusts a body only with the right signature header and returns its events.
    for (const plugin of ['demo-pay', 'other-pay']) {
      registerPaymentGateway(plugin, { id: 'demo', name: 'Demo', currencies: ['usd'], operations: plugin === 'demo-pay' ? ['checkout', 'webhook'] : ['checkout'] }, async (op, payload) => {
        if (op === 'checkout') return { url: 'https://pay.example/s', sessionId: `sess_${++session}` };
        const input = payload as { rawBody: string; headers: Record<string, string> };
        received.push(input);
        if (input.headers['x-demo-signature'] !== SIG) throw new Error('bad signature');
        return JSON.parse(input.rawBody) as unknown;
      });
    }
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    resetCheckoutLimits();
    await fetch(`${baseUrl}/api/v1/setup/install`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ siteTitle: 'G', adminUsername: 'admin', adminEmail: 'a@g.test', adminPassword: 'Password123' }) });
  });

  afterAll(async () => {
    removePaymentGatewaysForPlugin('demo-pay');
    removePaymentGatewaysForPlugin('other-pay');
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const checkout = async (gateway = 'demo-pay/demo') => {
    const { orderId } = await createCheckout(getDatabase(), 'shop', { gateway, currency: 'usd', items: [{ name: 'Ebook', amount: 1500, quantity: 1 }], successPath: '/thanks', cancelPath: '/cart' });
    const sessionId = String((await getOrder(getDatabase(), orderId))!.providerSessionId).split('#')[1];
    return { orderId, sessionId };
  };
  const send = (events: unknown[], sig = SIG, path = 'demo-pay/demo') =>
    fetch(`${baseUrl}/api/v1/payments/gateways/${path}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-Signature': sig, Cookie: 'mayo_session=secret' },
      body: JSON.stringify({ events }),
    });
  const status = async (id: string) => (await getOrder(getDatabase(), id))!.status;

  it('marks the order paid once, passing the raw body and only allowlisted headers to the gateway', async () => {
    const { orderId, sessionId } = await checkout();
    const events = [{ id: 'evt_1', type: 'paid', sessionId, amount: 1500, currency: 'usd' }];
    const res = await send(events);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toEqual({ processed: 1, duplicate: 0, ignored: 0 });
    expect(await status(orderId)).toBe('paid');
    const last = received.at(-1)!;
    expect(last.rawBody).toBe(JSON.stringify({ events }));
    expect(last.headers['x-demo-signature']).toBe(SIG);
    expect(last.headers.cookie).toBeUndefined();
    const again = await send(events);
    expect(((await again.json()) as { data: unknown }).data).toEqual({ processed: 0, duplicate: 1, ignored: 0 });
  });

  it('refuses a webhook the gateway rejects, and changes nothing', async () => {
    const { orderId, sessionId } = await checkout();
    const res = await send([{ id: 'evt_2', type: 'paid', sessionId, amount: 1500 }], 'forged');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_SIGNATURE');
    expect(await status(orderId)).toBe('pending');
  });

  it('flags a paid event that names no currency, even when the amount is right', async () => {
    const { orderId, sessionId } = await checkout();
    await send([{ id: 'evt_nocur', type: 'paid', sessionId, amount: 1500 }]);
    expect(await status(orderId)).toBe('flagged');
  });

  it('flags a wrong amount and handles expiry', async () => {
    const a = await checkout();
    const b = await checkout();
    await send([
      { id: 'evt_3', type: 'paid', sessionId: a.sessionId, amount: 1 },
      { id: 'evt_4', type: 'expired', sessionId: b.sessionId },
    ]);
    expect(await status(a.orderId)).toBe('flagged');
    expect(await status(b.orderId)).toBe('expired');
  });

  it("never touches another gateway's order, and 404s gateways without a webhook handler", async () => {
    const other = await checkout('other-pay/demo');
    const res = await send([{ id: 'evt_5', type: 'paid', sessionId: other.sessionId, amount: 1500 }]);
    expect(((await res.json()) as { data: unknown }).data).toEqual({ processed: 0, duplicate: 0, ignored: 1 });
    expect(await status(other.orderId)).toBe('pending');
    expect((await send([], SIG, 'other-pay/demo')).status).toBe(404);
    expect((await send([], SIG, 'nope/demo')).status).toBe(404);
  });
});
