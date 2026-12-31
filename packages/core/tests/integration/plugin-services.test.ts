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

// Services: one plugin answers another, only when declared by the owner and approved for the caller.
// Password settings: the admin can save them, nobody can read them back.

const OWNER = `
module.exports = {
  register(ctx) {
    ctx.services.provide('orders', async ({ query, plugin }) => {
      if (query.fail) throw new Error('no');
      if (query.big) return { text: 'x'.repeat(300 * 1024) };
      return { asked: plugin, page: query.page, items: [{ number: 'A-1' }] };
    });
  },
};`;

const CALLER = `
module.exports = {
  register(ctx) {
    const router = ctx.createRouter();
    router.post('/ask', async (req, res) => {
      try { res.json({ answer: await ctx.services.call(req.body.name, req.body.query) }); }
      catch (e) { res.status(400).json({ error: String(e.message) }); }
    }, { auth: 'public' });
    router.get('/read-secret', async (req, res) => {
      try { res.json({ plain: await ctx.options.get('api_key'), secret: await ctx.options.get('secret_api_key') }); }
      catch (e) { res.status(400).json({ error: String(e.message) }); }
    });
    ctx.mountApiRouter('/', router);
  },
};`;

describe('Plugin services and password settings', () => {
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
  const toggle = (slug: string, permissions: string[]) => send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions });
  const ask = async (name: string, query: unknown = {}) => {
    const res = await send('POST', '/api/v1/caller/ask', { name, query });
    return (await res.json()) as { answer?: unknown; error?: string };
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-services-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Services', adminUsername: 'admin', adminEmail: 'admin@services.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@services.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const provides = { services: [{ name: 'orders', description: 'Orders' }] };
    expect((await install('owner', { provides }, OWNER)).status).toBe(201);
    expect((await toggle('owner', [])).status).toBe(200);
    const permissions = ['admin:page', 'options:own', 'rest:register', 'services:owner/orders'];
    const settings = [{ key: 'api_key', label: 'API key', type: 'password' }];
    expect((await install('caller', { permissions, settings }, CALLER)).status).toBe(201);
    expect((await toggle('caller', permissions)).status).toBe(200);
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

  it('answers an approved plugin and tells the owner who asks', async () => {
    expect((await ask('owner/orders', { page: 2 })).answer).toEqual({ asked: 'caller', page: 2, items: [{ number: 'A-1' }] });
  });

  it('refuses a service without its permission, and an answer that is too large', async () => {
    expect((await ask('owner/customers')).error).toContain('services:owner/customers');
    expect((await ask('owner/orders', { big: true })).error).toContain('at most 262144 bytes');
  });

  it('gives null when the owner fails or is switched off', async () => {
    expect((await ask('owner/orders', { fail: true })).answer).toBeNull();
    expect((await toggle('owner', [])).status).toBe(200);
    expect((await ask('owner/orders')).answer).toBeNull();
  });

  it('stops a plugin that offers a service it did not declare', async () => {
    expect((await install('hidden', {}, OWNER)).status).toBe(201);
    const res = await toggle('hidden', []);
    expect(res.status).toBe(500);
    expect(await res.text()).toContain('provides.services');
  });

  it('saves a password setting that neither the admin API nor the plugin can read', async () => {
    const url = '/api/v1/plugins/caller/settings';
    expect((await send('PUT', url, { api_key: 'key-12345' })).status).toBe(200);
    const read = async () => {
      const text = await (await send('GET', url)).text();
      expect(text).not.toContain('key-12345');
      return (JSON.parse(text) as { data: { passwordsSet: string[] } }).data.passwordsSet;
    };
    expect(await read()).toEqual(['api_key']);
    // Saving the form with the field left empty keeps the value; null removes it.
    expect((await send('PUT', url, { api_key: '' })).status).toBe(200);
    expect(await read()).toEqual(['api_key']);
    const stolen = await (await send('GET', '/api/v1/caller/read-secret')).text();
    expect(stolen).not.toContain('key-12345');
    expect(stolen).toContain('secret_');
    expect((await send('PUT', url, { api_key: null })).status).toBe(200);
    expect(await read()).toEqual([]);
  });
});
