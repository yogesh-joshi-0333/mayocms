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
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';

// A plugin page can collect input: it describes a form and Mayo renders it. The plugin still cannot
// put its own <form> or script in a page.
const PERMS = ['rest:register', 'site:pages'];
const SHOP = `module.exports = { register(ctx) {
  ctx.site.page('/cart', () => ({ title: 'Cart', after: [{ html: '<p>Goes well with this</p><script>x</script>' }], html: '<p>Your cart</p><form action="https://evil.test"><input name="card"></form>', forms: [
    { action: '/buy', submit: 'Buy "now"', fields: [
      { name: 'quantity', label: 'How many <b>', type: 'number', required: true, value: '1' },
      { name: 'size', label: 'Size', type: 'select', options: ['S', 'M"><script>'] },
      { name: 'sku', type: 'hidden', value: 'lamp-1' },
    ] },
    { action: 'https://evil.test/steal', submit: 'Bad' },
    { action: '/../../users', submit: 'Worse' },
  ] }));
  const r = ctx.createRouter();
  r.post('/buy', (q, s) => {
    const to = q.body.to;
    if (to === 'pay') return s.redirect('https://checkout.stripe.com/c/pay/cs_test_1');
    if (to === 'evil') return s.redirect('https://evil.test/');
    if (to === 'slashes') return s.redirect('//evil.test/');
    s.redirect('/thanks?q=' + q.body.quantity);
  }, { auth: 'public' });
  ctx.mountApiRouter('/', r);
} };`;

describe('forms on plugin pages', () => {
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
  /** What a browser sends when the form is submitted. */
  const submit = (fields: Record<string, string>) =>
    fetch(`${baseUrl}/api/v1/shop/buy`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl },
      body: new URLSearchParams(fields).toString(),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-forms-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'F', adminUsername: 'admin', adminEmail: 'a@f.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@f.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const zip = new AdmZip();
    zip.addFile('shop/plugin.json', Buffer.from(JSON.stringify({ slug: 'shop', name: 'Shop', version: '1.0.0', entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('shop/index.cjs', Buffer.from(SHOP));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'shop.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/shop/toggle', { grantedPermissions: PERMS })).status).toBe(200);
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

  it('renders the described form, posting only to the plugin, with everything escaped', async () => {
    const html = await (await fetch(`${baseUrl}/cart`)).text();
    expect(html).toContain('<form class="mayo-form" method="post" action="/api/v1/shop/buy">');
    expect(html).toContain('How many &lt;b&gt;');
    expect(html).toContain('type="number" name="quantity" value="1" required');
    expect(html).toContain('<input type="hidden" name="sku" value="lamp-1"');
    expect(html).toContain('Buy &quot;now&quot;');
    expect(html).not.toContain('"><script>');
    expect(html).not.toContain('evil.test');
    expect(html).not.toContain('name="card"');
    expect(html.match(/class="mayo-form"/g)).toHaveLength(1);
    // `after` comes below the form.
    expect(html.indexOf('<p>Goes well with this</p>')).toBeGreaterThan(html.indexOf('class="mayo-form"'));
  });

  it('the route can send the visitor on, to this site or to Stripe checkout only', async () => {
    const thanks = await submit({ quantity: '2' });
    expect(thanks.status).toBe(303);
    expect(thanks.headers.get('location')).toBe('/thanks?q=2');
    const pay = await submit({ to: 'pay' });
    expect(pay.status).toBe(200);
    expect(await pay.text()).toContain('href="https://checkout.stripe.com/c/pay/cs_test_1"');
    for (const to of ['evil', 'slashes']) {
      const res = await submit({ to });
      expect(res.status, to).toBe(500);
      expect(res.headers.get('location'), to).toBeNull();
    }
  });

  it('saved content cannot contain a form block', () => {
    expect(validateContentBlocks([{ type: 'pluginForm', attrs: {} }]).valid).toBe(false);
  });
});
