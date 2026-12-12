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

// Plugin public pages (P1-8): `/cart`-style pages render inside the active theme's page template
// (Default and HTML-template themes here), are sanitised and never cached; real content wins.

const SHOP = `module.exports = { register(ctx) {
  ctx.site.page('/cart', ({ user, query }) => ({ title: 'Your cart', html: '<p>Items for ' + (user ? user.username : 'guest') + ' q=' + (query.q || '') + '</p><script>alert(1)</script>' }));
  ctx.site.page('/shop/:item', ({ params }) => params.item === 'missing' ? { title: 'Gone', html: '<p>No such product</p>', status: 404 } : { title: 'Product ' + params.item, html: '<p>Buy ' + params.item + '</p>' });
  ctx.site.page('/checkout', () => ({ redirect: '/cart' }));
  ctx.site.page('/about-us', () => ({ title: 'Plugin about', html: '<p>PLUGIN ABOUT</p>' }));
} };`;
const one = (path: string) => `module.exports = { register(ctx) { ctx.site.page('${path}', () => ({ title: 'x', html: 'x' })); } };`;

describe('plugin public pages', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const upload = (endpoint: string, file: string, zip: AdmZip) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), file);
    return fetch(`${baseUrl}${endpoint}`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const installPlugin = (slug: string, permissions: string[], code: string) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    return upload('/api/v1/plugins/upload', `${slug}.zip`, zip);
  };
  const activate = (slug: string, permissions: string[]) => send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions });
  const get = async (path: string, withCookie = false) => {
    const res = await fetch(`${baseUrl}${path}`, { redirect: 'manual', headers: withCookie ? { Cookie: cookie } : {} });
    return { status: res.status, cc: res.headers.get('cache-control') ?? '', location: res.headers.get('location'), html: await res.text() };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-pages-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'PageSite', adminUsername: 'admin', adminEmail: 'a@p.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@p.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    await send('POST', '/api/v1/content/page', { title: 'About us', slug: 'about-us', status: 'published', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'REAL ABOUT' }] }] });
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('needs site:pages, refuses reserved paths and paths another plugin uses', async () => {
    expect((await installPlugin('np', ['rest:register'], SHOP)).status).toBe(201);
    expect(JSON.stringify(await (await activate('np', ['rest:register'])).json())).toContain('lacks permission \\"site:pages\\"');
    expect((await installPlugin('rs', ['site:pages'], one('/admin/x'))).status).toBe(201);
    expect(await (await activate('rs', ['site:pages'])).text()).toContain('reserved by Mayo');
    expect((await installPlugin('shop', ['site:pages'], SHOP)).status).toBe(201);
    expect((await activate('shop', ['site:pages'])).status).toBe(200);
    expect((await installPlugin('shop2', ['site:pages'], one('/cart'))).status).toBe(201);
    expect(JSON.stringify(await (await activate('shop2', ['site:pages'])).json())).toContain('already used by the plugin \\"shop\\"');
  });

  it('renders inside the Default theme, sanitised, per viewer and never cached', async () => {
    const guest = await get('/cart?q=shoes');
    expect(guest.status).toBe(200);
    expect(guest.cc).toContain('no-store');
    expect(guest.html).toContain('Items for guest q=shoes');
    expect(guest.html).toContain('<title>Your cart');
    expect(guest.html).toContain('ap-footer');
    expect(guest.html).not.toContain('<script>alert(1)');
    expect((await get('/cart', true)).html).toContain('Items for admin');
    expect((await get('/shop/blue-shirt')).html).toContain('Buy blue-shirt');
    const missing = await get('/shop/missing');
    expect(missing.status).toBe(404);
    expect(missing.html).toContain('No such product');
    const redirect = await get('/checkout');
    expect(redirect.status).toBe(302);
    expect(redirect.location).toBe('/cart');
    expect((await get('/about-us')).html).toContain('REAL ABOUT');
    expect((await get('/nowhere')).status).toBe(404);
  });

  it('renders inside an HTML-template theme too', async () => {
    const tpl = '<!DOCTYPE html><html><head><title>{{pageTitle}}</title></head><body><header>THEME-HEADER</header><main>{{content}}</main><footer>THEME-FOOTER</footer></body></html>';
    const zip = new AdmZip();
    zip.addFile('plain/theme.json', Buffer.from(JSON.stringify({ slug: 'plain', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('plain/index.html', Buffer.from(tpl));
    zip.addFile('plain/post.html', Buffer.from(tpl));
    expect((await upload('/api/v1/themes/upload', 'plain.zip', zip)).status).toBe(201);
    expect((await send('POST', '/api/v1/themes/plain/activate', {})).status).toBe(200);

    const cart = await get('/cart?q=hat');
    expect(cart.status).toBe(200);
    expect(cart.cc).toContain('no-store');
    expect(cart.html).toContain('THEME-HEADER');
    expect(cart.html).toContain('THEME-FOOTER');
    expect(cart.html).toContain('Items for guest q=hat');
    expect(cart.html).not.toContain('<script>alert(1)');
    expect((await get('/shop/missing')).status).toBe(404);
    expect((await get('/checkout')).location).toBe('/cart');
    expect((await get('/about-us')).html).toContain('REAL ABOUT');
    expect((await get('/nowhere')).status).toBe(404);
  });
});
