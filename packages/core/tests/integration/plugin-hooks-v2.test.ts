import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Hooks v2: priorities, off(), plugin-defined actions and filters that other plugins listen to,
// declared in plugin.json "provides"; a plugin cannot fire hooks it does not own or declare.

const SHOP = `
module.exports = {
  register(ctx) {
    const router = ctx.createRouter();
    router.post('/pay', async (req, res) => {
      await ctx.hooks.emit('shop/order_paid', { orderId: 'o-1', total: 40 });
      const price = await ctx.filters.apply('shop/price', 100, { productId: 'p-1' });
      res.json({ price });
    }, { auth: 'public' });
    router.post('/undeclared', async (req, res) => {
      try { await ctx.hooks.emit('shop/secret_hook', {}); res.json({ ok: true }); }
      catch (e) { res.status(400).json({ error: String(e.message) }); }
    }, { auth: 'public' });
    ctx.mountApiRouter('/', router);
  },
};`;

const LMS = `
const log = [];
module.exports = {
  register(ctx) {
    ctx.hooks.on('shop/order_paid', async (p) => { log.push('late:' + p.orderId); }, { priority: 20 });
    ctx.hooks.on('shop/order_paid', async (p) => { log.push('early:' + p.orderId); }, { priority: 5 });
    const removed = async () => { log.push('removed'); };
    ctx.hooks.on('shop/order_paid', removed);
    ctx.hooks.off('shop/order_paid', removed);
    ctx.filters.on('shop/price', (v) => v * 2, { priority: 10 });
    ctx.filters.on('shop/price', (v) => v + 1, { priority: 1 });
    const router = ctx.createRouter();
    router.get('/log', (req, res) => res.json({ log }));
    router.post('/spoof', async (req, res) => {
      try { await ctx.hooks.emit('shop/order_paid', { orderId: 'fake' }); res.json({ ok: true }); }
      catch (e) { res.status(400).json({ error: String(e.message) }); }
    }, { auth: 'public' });
    ctx.mountApiRouter('/', router);
  },
};`;

describe('Hooks v2: plugin-defined actions and filters with priorities', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const install = async (slug: string, manifest: Record<string, unknown>, code: string) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', ...manifest })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const activate = (slug: string, permissions: string[]) => send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-hooks-v2-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Hooks', adminUsername: 'admin', adminEmail: 'admin@hooks.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@hooks.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    expect((await install('shop', { permissions: ['rest:register'], provides: { actions: ['order_paid'], filters: [{ name: 'price', description: 'Final price' }] } }, SHOP)).status).toBe(201);
    expect((await activate('shop', ['rest:register'])).status).toBe(200);
    const lmsPerms = ['rest:register', 'hooks:shop/order_paid', 'hooks:shop/price'];
    expect((await install('lms', { permissions: lmsPerms }, LMS)).status).toBe(201);
    expect((await activate('lms', lmsPerms)).status).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('delivers a plugin action to another plugin, in priority order, without removed handlers, once each', async () => {
    const pay = await send('POST', '/api/v1/shop/pay', {});
    expect(pay.status).toBe(200);
    // Filters: priority 1 (+1) then priority 10 (*2): (100 + 1) * 2.
    expect(((await pay.json()) as { price: number }).price).toBe(202);
    const log = ((await (await send('GET', '/api/v1/lms/log')).json()) as { log: string[] }).log;
    expect(log).toEqual(['early:o-1', 'late:o-1']);
  });

  it('refuses hooks a plugin does not declare or does not own', async () => {
    const undeclared = await send('POST', '/api/v1/shop/undeclared', {});
    expect(undeclared.status).toBe(400);
    expect(((await undeclared.json()) as { error: string }).error).toMatch(/provides/);
    const spoof = await send('POST', '/api/v1/lms/spoof', {});
    expect(spoof.status).toBe(400);
    const log = ((await (await send('GET', '/api/v1/lms/log')).json()) as { log: string[] }).log;
    expect(log).not.toContain('early:fake');
  });

  it('listening to another plugin hook needs that permission', async () => {
    const code = `module.exports = { register(ctx) { ctx.hooks.on('shop/order_paid', () => {}); } };`;
    expect((await install('nosy', { permissions: ['rest:register'] }, code)).status).toBe(201);
    const res = await activate('nosy', ['rest:register']);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await res.json())).toContain('hooks:shop/order_paid');
  });

  it('a plugin cannot reach the runner process through objects handed into the sandbox', async () => {
    const code = `module.exports = { register(ctx) {
      const r = ctx.createRouter();
      r.get('/probe', (req, res) => {
        const out = {};
        try { out.viaCtx = typeof ctx.hooks.on.constructor('return process')(); } catch (e) { out.viaCtx = 'blocked'; }
        try { out.viaModule = typeof module.constructor.constructor('return process')(); } catch (e) { out.viaModule = 'blocked'; }
        res.json(out);
      });
      ctx.mountApiRouter('/', r);
    } };`;
    expect((await install('probe', { permissions: ['rest:register'] }, code)).status).toBe(201);
    expect((await activate('probe', ['rest:register'])).status).toBe(200);
    const res = await send('GET', '/api/v1/probe/probe');
    expect(await res.json()).toEqual({ viaCtx: 'blocked', viaModule: 'blocked' });
  });
});
