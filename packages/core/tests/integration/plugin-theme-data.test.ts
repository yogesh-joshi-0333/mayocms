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
import { getPluginData, getPluginPart } from '../../src/server/theme-api.js';

const SHOP_PLUGIN = `
module.exports = {
  register(ctx) {
    ctx.site.data('products', (c) => {
      const all = [{ id: 'p1', title: 'Mug', price: 900 }, { id: 'p2', title: 'Hat <b>', price: 1500 }];
      const limit = Number(c.query.limit) || all.length;
      return { items: all.slice(0, limit), fn: () => 1 };
    });
    ctx.site.data('nothing', () => null);
    ctx.site.data('broken', () => { throw new Error('boom'); });
    ctx.site.part('product-grid', (c) => '<h2>Top ' + (c.query.n || 0) + '</h2><ul><li onclick="alert(1)">Mug</li></ul><script>alert(2)</script>');
  }
};`;

describe('R2.4: plugins share read-only data and template parts with themes (site:data)', () => {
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

  const upload = async (slug: string, permissions: string[], code: string) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    const res = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status).toBe(201);
  };
  const activate = (slug: string, permissions: string[]) =>
    send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-theme-data-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Theme data',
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

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a plugin without an approved site:data permission cannot register data', async () => {
    await upload('sneaky-shop', ['hooks:the_title'], SHOP_PLUGIN);
    const res = await activate('sneaky-shop', ['hooks:the_title']);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await res.json())).toContain('site:data');
    expect(await getPluginData('sneaky-shop', 'products')).toBeNull();
  });

  it('themes get a plain JSON copy of plugin data, with the query passed through', async () => {
    await upload('demo-shop', ['site:data'], SHOP_PLUGIN);
    expect((await activate('demo-shop', ['site:data'])).status).toBe(200);
    expect(await getPluginData('demo-shop', 'products')).toEqual({
      items: [{ id: 'p1', title: 'Mug', price: 900 }, { id: 'p2', title: 'Hat <b>', price: 1500 }],
    });
    expect(await getPluginData('demo-shop', 'products', { limit: 1 })).toEqual({ items: [{ id: 'p1', title: 'Mug', price: 900 }] });
  });

  it('template parts are sanitised', async () => {
    const html = await getPluginPart('demo-shop', 'product-grid', { n: 3 });
    expect(html).toContain('<h2>Top 3</h2><ul><li>Mug</li></ul>');
    expect(html).toContain('Mug');
    expect(html).not.toContain('alert(');
    expect(html).not.toContain('onclick');
  });

  it('falls back to null / empty when the plugin or name is missing, fails, or is off', async () => {
    expect(await getPluginData('demo-shop', 'nothing')).toBeNull();
    expect(await getPluginData('demo-shop', 'broken')).toBeNull();
    expect(await getPluginData('demo-shop', 'unknown')).toBeNull();
    expect(await getPluginData('no-such-plugin', 'products')).toBeNull();
    expect(await getPluginData('demo-shop', 'Bad:Name')).toBeNull();
    expect(await getPluginPart('no-such-plugin', 'product-grid')).toBe('');
    expect((await send('POST', '/api/v1/plugins/demo-shop/toggle', {})).status).toBe(200);
    expect(await getPluginData('demo-shop', 'products')).toBeNull();
    expect(await getPluginPart('demo-shop', 'product-grid')).toBe('');
  });
});
