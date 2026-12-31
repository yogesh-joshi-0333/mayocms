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
import { getRouteSeo, resolveRoute } from '../../src/server/theme-api.js';
import { sitemapXml } from '../../src/server/services/content/sitemap.js';

// Phase 5 S4 (core half) + #100 acceptance: a plugin product page carries SEO title,
// description, picture, canonical, Product/Offer JSON-LD and breadcrumbs built by core
// from plain fields; the plugin adds its addresses to the sitemap through the
// `sitemap_urls` filter (checked, de-duplicated, capped); a subscriber ("customer")
// cannot use admin-only API routes.

const SHOP = `module.exports = { register(ctx) {
  ctx.site.page('/shop/:item', ({ params }) => ({
    title: 'Product ' + params.item,
    html: '<p>Buy ' + params.item + ' for 499</p>',
    seo: {
      title: 'Mug | Buy online',
      description: 'A nice mug, in stock.',
      image: '/uploads/mug.png',
      canonical: '/shop/mug',
      product: { name: 'Mug', price: '499.00', currency: 'INR', availability: 'in_stock', sku: 'MUG-1', brand: 'Mayo' },
      breadcrumbs: [
        { name: 'Home', path: '/' },
        { name: 'Shop', path: '/shop' },
        { name: 'Mug', path: '/shop/mug' },
      ],
    },
  }));
  ctx.filters.on('sitemap_urls', (urls) => [
    ...urls,
    { path: '/shop/mug', lastmod: '2026-12-27T00:00:00.000Z', image: '/uploads/mug.png' },
    { path: '/shop/cup' },
    { path: '/shop/mug' },
    { path: 'https://evil.test/shop/mug' },
    { path: '//evil.test/x' },
    { path: '/admin' },
    { path: '/shop/<script>' },
    'junk',
  ]);
} };`;
const PERMS = ['site:pages', 'hooks:sitemap_urls'];

describe('shop product SEO + sitemap filter (S4 core)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let customerCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, as = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: as },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-shop-seo-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'ShopSite', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' }, '');
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@s.test', password: 'Password123' }, '');
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const zip = new AdmZip();
    zip.addFile('shop/plugin.json', Buffer.from(JSON.stringify({ slug: 'shop', name: 'shop', version: '1.0.0', entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('shop/index.cjs', Buffer.from(SHOP));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'shop.zip');
    const up = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/shop/toggle', { grantedPermissions: PERMS })).status).toBe(200);
    // A plain subscriber stands in for a shop customer (#100: denied the admin).
    expect((await send('POST', '/api/v1/users', { username: 'buyer', email: 'buyer@s.test', displayName: 'Buyer', password: 'Password123!', roleId: 'subscriber' })).status).toBeLessThan(300);
    const buyerLogin = await send('POST', '/api/v1/auth/login', { email: 'buyer@s.test', password: 'Password123!' }, '');
    customerCookie = buyerLogin.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(customerCookie).not.toBe('');
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('prints SEO title, description, picture, canonical and Product JSON-LD on the product page', async () => {
    const res = await fetch(`${baseUrl}/shop/mug`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Mug | Buy online');
    expect(html).toContain('A nice mug, in stock.');
    expect(html).toContain('/uploads/mug.png');
    expect(html).toMatch(/<link rel="canonical" href="[^"]*\/shop\/mug"/);
    expect(html).toContain('"@type":"Product"');
    expect(html).toContain('"price":"499.00"');
    expect(html).toContain('"priceCurrency":"INR"');
    expect(html).toContain('https://schema.org/InStock');
    expect(html).toContain('"@type":"BreadcrumbList"');
  });

  it('uses the picture for shared links only, never as the cover a theme prints above the page', async () => {
    const html = await (await fetch(`${baseUrl}/shop/mug`)).text();
    expect(html).toMatch(/<meta property="og:image" content="http[^"]*\/uploads\/mug\.png"/);
    const url = new URL(`${baseUrl}/shop/mug`);
    const route = await resolveRoute(url);
    expect(route.post).toBeTruthy();
    expect(route.post!.featuredImageUrl || route.post!.ogImage).toBeFalsy();
    expect((await getRouteSeo(route, url)).mayoImage).toMatch(/^http.*\/uploads\/mug\.png$/);
  });

  it('lists plugin addresses in the sitemap once, and only safe same-site paths', async () => {
    const xml = await sitemapXml('https://x.test');
    expect(xml).toContain('<loc>https://x.test/shop/mug</loc>');
    expect(xml).toContain('<loc>https://x.test/shop/cup</loc>');
    expect(xml!.match(/\/shop\/mug</g)).toHaveLength(1);
    expect(xml).not.toContain('evil.test');
    expect(xml).not.toContain('<loc>https://x.test/admin</loc>');
    expect(xml).not.toContain('<script>');
    expect(xml).toContain('<lastmod>2026-12-27T00:00:00.000Z</lastmod>');
    expect(xml).toContain('<image:loc>https://x.test/uploads/mug.png</image:loc>');
  });

  it('keeps plugin addresses exactly once across sitemap pages', async () => {
    const index = await sitemapXml('https://x.test', undefined, 2);
    expect(index).toContain('<sitemapindex');
    const parts: string[] = [];
    // Walk every file the index lists (archives/authors count towards the
    // pages, so the count grows with seeded content; a fixed four is brittle).
    for (let n = 1; n <= 50; n++) {
      const part = await sitemapXml('https://x.test', n, 2);
      if (!part) break;
      parts.push(part);
    }
    expect(parts.length).toBeGreaterThan(1);
    const locs = parts.join('').match(/<loc>[^<]+<\/loc>/g) ?? [];
    expect(new Set(locs).size).toBe(locs.length);
    expect(locs.filter((l) => l.includes('/shop/mug'))).toHaveLength(1);
    expect(locs.filter((l) => l.includes('/shop/cup'))).toHaveLength(1);
  });

  it('a customer (subscriber) is denied admin-only API routes (#100)', async () => {
    expect((await send('GET', '/api/v1/users', undefined, customerCookie)).status).toBe(403);
    expect((await send('PUT', '/api/v1/settings', { siteTitle: 'Hacked' }, customerCookie)).status).toBe(403);
    expect((await send('GET', '/api/v1/plugins', undefined, customerCookie)).status).toBe(403);
  });
});
