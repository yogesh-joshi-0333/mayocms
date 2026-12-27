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

// Finished plugin pages: a plugin gives data (`view`), Mayo checks and prints it, and the side drawer shows the visitor's own cart.

const SHOP = `module.exports = { register(ctx) {
  const carts = new Map();
  const view = (visitor) => { const n = carts.get(visitor) || 0; return { type: 'cart', count: n, lines: n ? [{ title: 'Mug <b>', price: '$' + n, quantity: n, update: { action: '/update', name: 'q_0', values: { h_0: 'mug' } } }] : [], sums: [{ label: 'Total', value: '$' + n, strong: true }], checkout: { label: 'Checkout', url: '/cart/checkout' } }; };
  ctx.site.page('/cart', ({ visitor, drawer }) => ({ title: 'Your cart', view: view(visitor), html: 'OLD CART ' + drawer }));
  ctx.site.page('/shop', () => ({ title: 'Shop', html: '<p>OLD HTML</p>', sections: [{ html: '<p>OLD SECTION</p>' }], forms: [{ action: '/old' }], view: { type: 'product-list', count: '2 products',
    items: [
      { title: '<img src=x onerror=alert(1)>', url: '/shop/mug', price: '$5', image: { src: 'https://evil.test/a.png' }, add: { action: '/add', values: { handle: 'mug' } } },
      { title: 'Hat', url: '/shop/hat', price: '$9', was: '$12', image: { src: '/uploads/hat.png', alt: 'A "hat"' }, soldOut: true, add: { action: '/../../auth/logout', values: {} } } ] } }));
  ctx.site.page('/shop/:item', ({ params }) => ({ title: 'Mug', html: '<p>OLD PRODUCT</p>', view: { type: 'product', title: 'Mug', images: params.item === 'bad' ? 'x' : [{ src: '/uploads/../secret.png' }, { src: '/uploads/mug.png' }], buy: { action: '/add', values: { handle: 'mug' }, options: [{ name: 'variant', label: 'Size', choices: [{ value: 'S', label: 'Small', disabled: true }, { value: 'M', label: 'Medium' }] }], quantity: { name: 'quantity', max: 3 } }, link: params.item === 'js' ? { label: 'x', url: 'javascript:alert(1)' } : undefined } }));
  ctx.site.page('/cart/checkout', () => ({ title: 'Checkout', view: { type: 'checkout', steps: [{ label: 'Cart', url: '/cart' }, { label: 'Details', current: true }, { label: 'Done' }], form: { action: '/pay', submit: 'Pay $5', groups: [{ title: 'Contact', fields: [{ name: 'email', label: 'Email', type: 'email', required: true, autocomplete: 'email', error: 'Please add your email.' }] }] }, lines: [], sums: [] } }));
  ctx.site.page('/plans', () => ({ title: 'Plans', html: 'OLD PLANS', view: { type: 'plan-list', plans: [{ title: 'Gold <i>', price: '$9', period: 'a month', features: ['One', '<b>Two</b>'], buy: { action: '/add', label: 'Join', values: { plan: 'gold' } } }, { title: 'Free', current: true, link: { label: 'x', url: '/x' } }] } }));
  ctx.site.page('/courses', () => ({ title: 'Courses', html: 'OLD COURSES', view: { type: 'course-list', items: [{ title: 'Bread', url: '/courses/bread', meta: ['Anna', '3 h'], progress: 40, price: '$5' }] } }));
  ctx.site.page('/courses/:slug', ({ params }) => ({ title: 'Course', html: 'OLD COURSE', view: params.slug === 'bad' ? { type: 'course', title: 5 } : { type: 'course', title: 'Bread', enroll: { action: '/add', label: 'Enroll now' }, progress: { percent: 40, label: '2 of 5' }, lessons: [{ title: 'One', url: '/courses/bread/one', done: true }, { title: 'Two <u>', url: 'javascript:1', locked: true }] } }));
  const mail = (submit) => [{ action: '/add', submit, fields: [{ name: 'email', label: 'Your email', type: 'email', required: true }, { name: 'size', label: 'Size', type: 'select', options: ['Small', { value: 'l', label: 'Large' }] }] }];
  ctx.site.page('/with-forms/:kind', ({ params }) => ({ title: 'T', html: 'OLD', view: params.kind === 'plan' ? { type: 'plan-list', plans: [{ title: 'Gold' }], forms: mail('Join now') } : params.kind === 'course' ? { type: 'course', title: 'Bread', forms: mail('Buy now') } : { type: 'lesson', title: 'One', notes: [{ text: 'First <b>', link: { label: 'Sign in', url: '/login?next=/x' } }, { text: 'Bad', link: { label: 'No', url: 'javascript:alert(1)' } }], image: { src: '/uploads/l.png', alt: 'Dough' }, forms: mail('Mark as complete') } }));
  ctx.site.page('/lesson', () => ({ title: 'Lesson', html: 'OLD LESSON', view: { type: 'lesson', title: 'One', body: 'Hello <script>x</script>', side: { title: 'Lessons', progress: { percent: 20, label: '1 of 5' }, lessons: [{ title: 'One', url: '/lesson', current: true }] }, next: { label: 'Next', url: '/lesson2' } } }));
  ctx.site.page('/book', () => ({ title: 'Book', html: 'OLD BOOK', view: { type: 'booking', services: [{ title: 'Cut', url: '/book?s=cut', price: '$20' }], days: { title: 'Day', links: [{ label: 'Mon', url: '/book?d=1', current: true }] }, slots: { title: 'Time', links: [{ label: '10:00', url: '/book?t=10' }, { label: '11:00', url: '/book?t=11', disabled: true }] }, form: { action: '/add', submit: 'Book', fields: [{ name: 'email', label: 'Email', type: 'email' }] } } }));
  const routes = ctx.createRouter();
  routes.post('/add', async (req, res) => { carts.set(req.visitor, (carts.get(req.visitor) || 0) + 1); return res.redirect('/cart'); }, { auth: 'public' });
  ctx.mountApiRouter('/', routes);
} };`;
const PERMISSIONS = ['site:pages', 'site:session', 'rest:register'];

describe('plugin page views', () => {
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

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-views-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'PageSite', adminUsername: 'admin', adminEmail: 'a@p.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@p.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  /** A visitor with a cookie jar of its own. */
  const visitor = () => {
    let jar = '';
    return async (path: string, form?: Record<string, string>) => {
      const res = await fetch(`${baseUrl}${path}`, { method: form ? 'POST' : 'GET', redirect: 'manual', headers: { Cookie: jar, Origin: baseUrl }, body: form ? new URLSearchParams(form) : undefined });
      for (const c of res.headers.getSetCookie()) if (c.startsWith('mayo_visitor=')) jar = c.split(';')[0]!;
      return { status: res.status, cc: res.headers.get('cache-control') ?? '', type: res.headers.get('content-type') ?? '', text: await res.text() };
    };
  };

  it('is off until a plugin has pages: no parts and no cart', async () => {
    const get = visitor();
    expect((await get('/')).text).not.toContain('/__mayo/parts');
    expect((await get('/__mayo/cart')).status).toBe(404);
    expect((await installPlugin('shopkit', PERMISSIONS, SHOP)).status).toBe(201);
    expect((await activate('shopkit', PERMISSIONS)).status).toBe(200);
  });

  it('prints a list from data: escaped, own pictures only, own routes only, in place of the old html', async () => {
    const { status, text } = await visitor()('/shop');
    expect(status).toBe(200);
    const main = text.slice(text.indexOf('<main'), text.indexOf('</main>'));
    expect(main).toContain('mv-product-list');
    expect(main).not.toMatch(/OLD (HTML|SECTION)/);
    expect(main).not.toContain('<img src=x');
    expect(main).not.toContain('evil.test');
    expect(main).toContain('src="/uploads/hat.png"');
    expect(main).toContain('Sold out');
    expect(main).toContain('action="/api/v1/shopkit/add"');
    expect(main).not.toContain('logout');
    expect(text).toContain('/__mayo/parts.css');
    expect(text).toContain('/__mayo/parts.js');
    expect(text).toContain('href="/cart"'); // the default theme's cart link
  });

  it('prints a product with options and pictures, and falls back to html when the view is not valid', async () => {
    const get = visitor();
    const { text } = await get('/shop/mug');
    expect(text).toContain('src="/uploads/mug.png"');
    expect(text).not.toContain('secret.png');
    expect(text).toMatch(/value="S" required disabled/);
    expect(text).toMatch(/value="M" required checked/);
    expect(text).toMatch(/name="quantity" min="1" required value="1" type="number" inputmode="numeric" max="3"/);
    expect((await get('/shop/bad')).text).toContain('OLD PRODUCT');
    const js = (await get('/shop/js')).text;
    expect(js).toContain('mv-product');
    expect(js).not.toContain('javascript:');
  });

  it('prints the forms of a plan, a course and a lesson, with plain or named options, and the lesson picture', async () => {
    const get = visitor();
    for (const [kind, button] of [['plan', 'Join now'], ['course', 'Buy now'], ['lesson', 'Mark as complete']] as const) {
      const html = (await get(`/with-forms/${kind}`)).text;
      expect(html).toMatch(new RegExp(`action="/api/v1/[a-z-]+/add"[\\s\\S]*name="email"[\\s\\S]*>${button}</button>`));
      expect(html).toMatch(/<option value="Small"[^>]*>Small<\/option>/);
      expect(html).toMatch(/<option value="l"[^>]*>Large<\/option>/);
    }
    const lesson = (await get('/with-forms/lesson')).text;
    expect(lesson).toContain('src="/uploads/l.png"');
    expect(lesson).toMatch(/First &lt;b&gt; <a class="mv-link" href="\/login\?next=\/x">Sign in<\/a>/);
    expect(lesson).toContain('Bad');
    expect(lesson).not.toContain('javascript:');
  });

  it('prints plans, courses, a lesson and a booking from data, escaped, with own routes only', async () => {
    const get = visitor();
    const plans = (await get('/plans')).text;
    expect(plans).toContain('mv-plan-list');
    expect(plans).not.toContain('OLD PLANS');
    expect(plans).toContain('Gold &lt;i&gt;');
    expect(plans).not.toContain('<b>Two</b>');
    expect(plans).toContain('action="/api/v1/shopkit/add"');
    expect(plans).toContain('Your plan');
    const list = (await get('/courses')).text;
    expect(list).toContain('mv-course-list');
    expect(list).toContain('Anna · 3 h');
    expect(list).toContain('<progress max="100" value="40">');
    const course = (await get('/courses/bread')).text;
    expect(course).toContain('Enroll now');
    expect(course).toContain('Two &lt;u&gt;');
    expect(course).not.toContain('javascript:');
    expect(course).toContain('href="/courses/bread/one"');
    expect((await get('/courses/bad')).text).toContain('OLD COURSE');
    const lesson = (await get('/lesson')).text;
    expect(lesson).toContain('mv-lesson');
    expect(lesson).toContain('Hello &lt;script&gt;x&lt;/script&gt;');
    expect(lesson).toContain('aria-current="page"');
    const book = (await get('/book')).text;
    expect(book).toContain('mv-booking');
    expect(book).toContain('aria-disabled="true">11:00');
    expect(book).toContain('href="/book?t=10"');
    expect(book).toContain('action="/api/v1/shopkit/add"');
  });

  it('puts a refusal at its field', async () => {
    const { text } = await visitor()('/cart/checkout');
    expect(text).toMatch(/type="email" name="email" required autocomplete="email" aria-invalid="true" aria-describedby="mv-c0-email-e"/);
    expect(text).toContain('id="mv-c0-email-e">Please add your email.');
  });

  it('gives every visitor only their own cart, never cached, also beside a cached page', async () => {
    const [ann, ben] = [visitor(), visitor()];
    await ann('/cart');
    await ben('/cart');
    await ann('/api/v1/shopkit/add', { handle: 'mug' });
    await ann('/api/v1/shopkit/add', { handle: 'mug' });
    const home = await ann('/');
    expect(home.text).not.toContain('mv-badge');
    const mine = await ann('/__mayo/cart');
    expect(mine.cc).toBe('private, no-store');
    const cart = JSON.parse(mine.text) as { count: number; html: string };
    expect(cart.count).toBe(2);
    expect(cart.html).toContain('Mug &lt;b&gt;');
    expect(cart.html).toContain('action="/api/v1/shopkit/update"');
    expect(JSON.parse((await ben('/__mayo/cart')).text)).toMatchObject({ count: 0 });
    expect(JSON.parse((await visitor()('/__mayo/cart')).text)).toMatchObject({ count: 0 });
  });

  it('serves its own stylesheet and script', async () => {
    const get = visitor();
    expect((await get('/__mayo/parts.css')).type).toContain('text/css');
    expect((await get('/__mayo/parts.js')).type).toContain('javascript');
    expect((await get('/__mayo/parts.txt')).status).toBe(404);
  });
});
