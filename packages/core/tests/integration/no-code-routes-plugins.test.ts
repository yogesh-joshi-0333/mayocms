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
import { getPluginFailureCount } from '../../src/server/services/plugins/plugin-loader.js';

const ACTION_PLUGIN = `
module.exports = {
  register(ctx) {
    ctx.routes.action('hello', (req) => ({
      html: '<h1>Hi ' + (req.params.name || '') + '</h1><script>alert(1)</script><img src=x onerror=alert(2)><p>' + JSON.stringify({ q: req.query, member: req.viewer.isMember, role: req.viewer.roleId, keys: Object.keys(req) }) + '</p>',
    }));
    ctx.routes.action('data', (req) => ({ status: 201, json: { method: req.method, body: req.body, params: req.params } }));
    ctx.routes.action('go', () => ({ redirect: '/somewhere' }));
    ctx.routes.action('evil-go', () => ({ redirect: '//evil.example' }));
    ctx.routes.action('throws', () => { throw new Error('boom'); });
    ctx.routes.action('slow', () => { const end = Date.now() + 3000; while (Date.now() < end) {} return { html: 'late' }; });
    ctx.routes.action('junk', () => 42);
  }
};`;

// Plugin processes behave the same on every database, so this file runs on SQLite only.
describe('F13 plugin route actions and the custom-code skeleton', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return res;
  };
  const upload = async (slug: string, files: Record<string, string | Buffer>) => {
    const zip = new AdmZip();
    for (const [name, content] of Object.entries(files)) zip.addFile(`${slug}/${name}`, Buffer.isBuffer(content) ? content : Buffer.from(content));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    const res = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status, await res.clone().text()).toBe(201);
  };
  const manifest = (slug: string, permissions: string[]) => JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions });
  const activate = (slug: string, permissions: string[]) => send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions });
  const route = async (body: Record<string, unknown>) => {
    const res = await send('POST', '/api/v1/routes', body);
    return { status: res.status, json: (await res.json()) as { data?: { id: string }; error?: { message: string } } };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-route-actions-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Actions',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    for (const slug of ['acts', 'sneaky-acts', 'route-hello-name']) await send('POST', `/api/v1/plugins/${slug}/toggle`, {}).catch(() => undefined);
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('an unapproved plugin cannot register actions; nothing is listed or saveable', async () => {
    await upload('sneaky-acts', { 'plugin.json': manifest('sneaky-acts', ['site:render']), 'index.cjs': ACTION_PLUGIN });
    const res = await activate('sneaky-acts', ['site:render']);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await res.text()).toContain('routes:action');
    const list = (await (await send('GET', '/api/v1/routes')).json()) as { data: { pluginActions: unknown[] } };
    expect(list.data.pluginActions).toEqual([]);
    expect((await route({ method: 'GET', path: '/hi', action: 'plugin', target: 'sneaky-acts/hello' })).status).toBe(400);
  });

  it('an approved plugin action serves a route with a safe request and sanitised output', async () => {
    await upload('acts', { 'plugin.json': manifest('acts', ['routes:action']), 'index.cjs': ACTION_PLUGIN });
    expect((await activate('acts', ['routes:action'])).status).toBe(200);
    const list = (await (await send('GET', '/api/v1/routes')).json()) as { data: { pluginActions: Array<{ id: string }> } };
    expect(list.data.pluginActions.map((a) => a.id)).toEqual(['acts/data', 'acts/evil-go', 'acts/go', 'acts/hello', 'acts/junk', 'acts/slow', 'acts/throws']);
    expect((await route({ method: 'GET', path: '/x', action: 'plugin', target: 'acts/nope' })).status).toBe(400);
    expect((await route({ method: 'DELETE', path: '/x', action: 'plugin', target: 'acts/hello' })).status).toBe(400);

    expect((await route({ method: 'GET', path: '/hi/:name', action: 'plugin', target: 'acts/hello' })).status).toBe(201);
    const page = await fetch(`${baseUrl}/hi/ann?x=1`, { headers: { Cookie: `${cookie}; other=secret` } });
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('private, no-store');
    const html = await page.text();
    expect(html).toContain('<h1>Hi ann</h1>');
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('onerror');
    expect(html).toContain('{"q":{"x":"1"},"member":true,"role":"super-admin"');
    expect(html).not.toContain('secret');
    // Only these keys: no cookies, headers or tokens.
    expect(html).toContain('"keys":["method","path","params","query","body","viewer"]');

    // POST action: same-origin only, gets the parsed body, answers JSON.
    expect((await route({ method: 'POST', path: '/data/:id', action: 'plugin', target: 'acts/data' })).status).toBe(201);
    const posted = await send('POST', '/data/7', { a: 1 });
    expect(posted.status).toBe(201);
    expect(await posted.json()).toEqual({ method: 'POST', body: { a: 1 }, params: { id: '7' } });
    expect((await send('POST', '/data/7', { a: 1 }, { Origin: 'https://evil.example' })).status).toBe(403);

    expect((await route({ method: 'GET', path: '/go', action: 'plugin', target: 'acts/go' })).status).toBe(201);
    expect((await send('GET', '/go')).headers.get('location')).toBe('/somewhere');
    expect((await route({ method: 'GET', path: '/evil-go', action: 'plugin', target: 'acts/evil-go' })).status).toBe(201);
    expect((await send('GET', '/evil-go')).status).toBe(500);
    expect((await route({ method: 'GET', path: '/junk', action: 'plugin', target: 'acts/junk' })).status).toBe(201);
    expect((await send('GET', '/junk')).status).toBe(500);
  });

  it('a throwing or slow action gives a 500 page, counts a failure, and the server keeps working', async () => {
    expect((await route({ method: 'GET', path: '/throws', action: 'plugin', target: 'acts/throws' })).status).toBe(201);
    expect((await route({ method: 'GET', path: '/slow', action: 'plugin', target: 'acts/slow' })).status).toBe(201);
    const before = getPluginFailureCount('acts');
    const thrown = await send('GET', '/throws');
    expect(thrown.status).toBe(500);
    expect(await thrown.text()).not.toContain('boom');
    expect(getPluginFailureCount('acts')).toBe(before + 1);
    const slow = await send('GET', '/slow');
    expect(slow.status).toBe(500);
    expect(getPluginFailureCount('acts')).toBeGreaterThanOrEqual(before + 2);
    expect((await send('GET', '/api/v1/health')).status).toBe(200);
    // The killed process restarts (backoff 0.5 s) and serves again.
    await new Promise((r) => setTimeout(r, 2500));
    expect((await send('GET', '/hi/bob')).status).toBe(200);
  });

  it('a deactivated plugin action makes the route unavailable (503), not broken', async () => {
    expect((await send('POST', '/api/v1/plugins/acts/toggle', {})).status).toBe(200);
    expect((await send('GET', '/hi/ann')).status).toBe(503);
  });

  it('custom code: downloads a plugin skeleton for a route that installs and serves it', async () => {
    const created = await route({ method: 'GET', path: '/hello/:name', action: 'redirect', target: '/' });
    expect(created.status).toBe(201);
    const res = await send('GET', `/api/v1/routes/${created.json.data!.id}/plugin.zip`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain('route-hello-name.zip');
    const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));
    const names = zip.getEntries().map((e) => e.entryName).sort();
    expect(names).toEqual(['route-hello-name/README.md', 'route-hello-name/index.cjs', 'route-hello-name/plugin.json']);
    const pluginJson = JSON.parse(zip.readAsText('route-hello-name/plugin.json')) as { permissions: string[] };
    expect(pluginJson.permissions).toEqual(['routes:action']);
    const files = Object.fromEntries(zip.getEntries().map((e) => [e.entryName.split('/')[1]!, e.getData()]));
    await upload('route-hello-name', files);
    expect((await activate('route-hello-name', ['routes:action'])).status).toBe(200);
    const update = await send('PUT', `/api/v1/routes/${created.json.data!.id}`, { method: 'GET', path: '/hello/:name', action: 'plugin', target: 'route-hello-name/handle' });
    expect(update.status, await update.clone().text()).toBe(200);
    expect(await (await send('GET', '/hello/ann')).text()).toContain('<h1>Hello ann</h1>');
    expect(await (await send('GET', '/hello/ann?format=json')).json()).toMatchObject({ params: { name: 'ann' }, member: true });
  });
});
