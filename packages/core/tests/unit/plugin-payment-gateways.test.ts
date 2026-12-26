import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { activatePluginInWorkerSandbox } from '../../src/server/services/shared/security-scanner.js';
import {
  listPaymentGateways,
  parseGatewayInfo,
  removePaymentGatewaysForPlugin,
  runPaymentGateway,
} from '../../src/server/services/payments/gateway-registry.js';
import { describePermissionPlainEnglish, isValidPluginPermission } from '../../src/server/services/plugins/plugin-permissions.js';

const GATEWAY_PLUGIN = `
module.exports = { register(ctx) {
  ctx.payments.gateway({ id: 'demo', name: 'Demo Pay', currencies: ['usd', 'eur', 'usd'] }, {
    checkout: (input) => ({ url: 'https://pay.example/session/' + input.orderId, sessionId: 's_' + input.orderId }),
    webhook: (input) => ({ events: [{ type: 'paid', sessionId: input.body.id }] }),
  });
} };`;

const noHooks = { on: () => undefined } as never;
const dirs: string[] = [];
const workers: Array<{ terminate: () => Promise<void> }> = [];

async function start(slug: string, code: string, grantedPermissions: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'mayo-gateway-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'index.cjs'), code);
  const worker = await activatePluginInWorkerSandbox(join(dir, 'index.cjs'), slug, noHooks, noHooks, undefined, { pluginDir: dir, grantedPermissions });
  workers.push(worker);
  return worker;
}

afterAll(async () => {
  for (const w of workers) await w.terminate();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('R2 payment gateway plugins', () => {
  it('a plugin with payments:gateway registers a gateway the host can call', async () => {
    await start('demo-pay', GATEWAY_PLUGIN, ['payments:gateway']);
    expect(listPaymentGateways()).toEqual([
      { key: 'demo-pay/demo', plugin: 'demo-pay', id: 'demo', name: 'Demo Pay', currencies: ['usd', 'eur'], operations: ['checkout', 'webhook'] },
    ]);
    await expect(runPaymentGateway('demo-pay/demo', 'checkout', { orderId: 'o1' })).resolves.toEqual({ url: 'https://pay.example/session/o1', sessionId: 's_o1' });
    await expect(runPaymentGateway('demo-pay/demo', 'webhook', { body: { id: 'x' } })).resolves.toEqual({ events: [{ type: 'paid', sessionId: 'x' }] });
    await expect(runPaymentGateway('demo-pay/demo', 'refund', {})).rejects.toThrow(/no refund handler/);
    await expect(runPaymentGateway('nope/demo', 'checkout', {})).rejects.toThrow(/Unknown payment gateway/);
    removePaymentGatewaysForPlugin('demo-pay');
    expect(listPaymentGateways()).toEqual([]);
  }, 30_000);

  it('refuses a gateway without the permission', async () => {
    await expect(start('no-perm', GATEWAY_PLUGIN, ['payments:checkout'])).rejects.toThrow(/lacks permission "payments:gateway"/);
    expect(listPaymentGateways()).toEqual([]);
  }, 30_000);

  it("sends the buyer to the gateway's page that checkout returned, and to no other page of that host", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-gateway-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'index.cjs'), `module.exports = { register(ctx) {
      const r = ctx.createRouter();
      r.post('/guess', (_req, res) => res.redirect('https://pay.example/session/o1'), { auth: 'public' });
      r.post('/buy', async (_req, res) => res.redirect((await ctx.payments.checkout({})).url), { auth: 'public' });
      r.post('/other', (_req, res) => res.redirect('https://pay.example/session/o2'), { auth: 'public' });
      ctx.mountApiRouter('/', r);
    } };`);
    const app = express();
    const worker = await activatePluginInWorkerSandbox(join(dir, 'index.cjs'), 'tiny-shop', noHooks, noHooks, (_prefix, router) => { app.use(router); }, {
      pluginDir: dir,
      grantedPermissions: ['rest:register', 'payments:checkout'],
      apiHandler: async () => ({ orderId: 'o1', url: 'https://pay.example/session/o1' }),
    });
    workers.push(worker);
    const server = app.listen(0);
    const post = (path: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST' });
    try {
      expect((await post('/guess')).status).toBe(500); // before any checkout
      const page = await post('/buy');
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('href="https://pay.example/session/o1"');
      expect((await post('/other')).status).toBe(500);
    } finally {
      server.close();
    }
  }, 30_000);

  it('validates gateway info and knows the permission', () => {
    expect(parseGatewayInfo({ id: 'Bad Id', name: 'x', currencies: ['usd'], operations: ['checkout'] })).toMatch(/Invalid gateway id/);
    expect(parseGatewayInfo({ id: 'ok', name: '', currencies: ['usd'], operations: ['checkout'] })).toMatch(/name/);
    expect(parseGatewayInfo({ id: 'ok', name: 'Ok', currencies: ['USD'], operations: ['checkout'] })).toMatch(/currencies/);
    expect(parseGatewayInfo({ id: 'ok', name: 'Ok', currencies: ['usd'], operations: ['refund'] })).toMatch(/checkout handler/);
    expect(isValidPluginPermission('payments:gateway')).toBe(true);
    expect(describePermissionPlainEnglish('payments:gateway')).toMatch(/payment gateway/);
  });
});
