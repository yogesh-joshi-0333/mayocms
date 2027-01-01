import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import AdmZip from 'adm-zip';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { createNoCodeRoute, patternsOverlap, syncNoCodeRoutes } from '../../src/server/services/routes/no-code-routes.js';
import { getSharedState } from '../../src/server/services/shared/shared-state.js';

// Runs on SQLite by default, and on PostgreSQL or MySQL when DATABASE_CLIENT=postgres|mysql and DATABASE_URL are set
// (tests/setup/server-database.ts gives the app a fresh database). MAYO_SHARED_STATE=db so the
// multi-server reload path is exercised.
const serverEngine =
  (process.env.DATABASE_CLIENT === 'postgres' || process.env.DATABASE_CLIENT === 'mysql') && process.env.DATABASE_URL
    ? process.env.DATABASE_CLIENT
    : null;
const onMysql = serverEngine === 'mysql';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses in assertions
type Json = { success: boolean; data?: any; error?: { code: string; message: string; details?: any } };

describe(`F13 no-code routes (${serverEngine ?? 'sqlite'})`, () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let admin = '';
  let member = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, url: process.env.DATABASE_URL, mode: process.env.MAYO_SHARED_STATE, mysqlFlag: process.env.MAYO_EXPERIMENTAL_MYSQL };
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  const send = async (method: string, path: string, body?: unknown, cookie = admin) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const get = async (path: string, cookie = '', headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { redirect: 'manual', headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const login = async (user: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: user, password }),
    });
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const route = (body: Record<string, unknown>, cookie = admin) => send('POST', '/api/v1/routes', body, cookie);

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-routes-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.MAYO_SHARED_STATE = 'db';
    loadEnvConfig(true);
    if (onMysql) process.env.MAYO_EXPERIMENTAL_MYSQL = '1';
    if (!serverEngine) process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');

    // A developer route (routes.ts) and a site view for the list page.
    mkdirSync(join(site, 'controllers'), { recursive: true });
    mkdirSync(join(site, 'views'), { recursive: true });
    writeFileSync(join(site, 'routes.ts'), `export default [{ method: 'GET', path: '/dev/:thing', controller: 'DevController.show' }];\n`);
    writeFileSync(join(site, 'controllers', 'DevController.mjs'), `export default { show(ctx) { return 'developer route'; } };\n`);
    writeFileSync(join(site, 'views', 'product-card.html'), '<div class="card"><a href="{{_url}}">{{name}}</a> <span class="price">{{price}}</span> {{{name}}}</div>\n');

    resetRateLimiters();
    closeDatabase();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const databaseUrl = serverEngine ? process.env.DATABASE_URL : undefined;

    const install = await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Shop',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: serverEngine ?? 'sqlite',
        ...(databaseUrl ? { databaseUrl } : {}),
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      ''
    );
    expect(install.status, JSON.stringify(install.json)).toBe(200);
    admin = await login('admin', 'SuperSecret123!');
    expect(admin).not.toBe('');
    expect(
      (await send('POST', '/api/v1/users', { username: 'mia', email: 'mia@example.com', displayName: 'Mia', password: 'MemberPass123!', roleId: 'subscriber' })).status
    ).toBe(201);
    member = await login('mia', 'MemberPass123!');
    expect(member).not.toBe('');
  });

  afterAll(async () => {
    server?.close();
    closeDatabase();
    restore('MAYO_SITE_DIR', prev.site);
    restore('DATABASE_PATH', prev.db);
    restore('DATABASE_URL', prev.url);
    restore('MAYO_SHARED_STATE', prev.mode);
    restore('MAYO_EXPERIMENTAL_MYSQL', prev.mysqlFlag);
    loadEnvConfig(true);
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('acceptance: a Products catalogue built only through the admin APIs (members-only price)', async () => {
    // 1. Model (Model Builder API). Not public: the routes decide what visitors see.
    const model = await send('POST', '/api/v1/schema/models', {
      slug: 'product',
      label: 'Product',
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true },
        { name: 'slug', label: 'Slug', type: 'slug', required: true, unique: true },
        { name: 'price', label: 'Price', type: 'decimal' },
        { name: 'body', label: 'Description', type: 'richtext' },
        { name: 'arrives_at', label: 'Arrives', type: 'datetime' },
      ],
    });
    expect(model.status, JSON.stringify(model.json)).toBe(201);
    for (const p of [
      { name: 'Blue <script>alert(1)</script> Mug', slug: 'blue-mug', price: '12.75', arrives_at: '2027-02-01T04:30:00.000Z', body: '<p>Nice <strong>mug</strong></p><script>alert(2)</script><img src=x onerror="alert(3)">' },
      { name: 'Red Cup', slug: 'red-cup', price: '9.99', body: '<p>Red</p>' },
    ]) {
      expect((await send('POST', '/api/v1/models/product', p)).status).toBe(201);
    }

    // 2. List page + detail page, price for members only.
    const rules = { memberFields: ['price'] };
    const list = await route({ method: 'GET', path: '/shop', action: 'list', model: 'product', title: 'Our products', sort: 'name', rules });
    expect(list.status, JSON.stringify(list.json)).toBe(201);
    const detail = await route({ method: 'GET', path: '/products/:slug', action: 'show', model: 'product', rules });
    expect(detail.status, JSON.stringify(detail.json)).toBe(201);

    // 3. Anonymous: names and links, no price, escaped values, sanitised richtext.
    const anonList = await get('/shop');
    expect(anonList.status).toBe(200);
    // Drawn inside the active theme (its header and footer), with the title printed once.
    expect(anonList.text.match(/<h1[^>]*>Our products<\/h1>/g)).toHaveLength(1);
    expect(anonList.text).toContain('class="ap-header"');
    expect(anonList.text).toContain('class="ap-footer"');
    expect(anonList.text).not.toMatch(/mayo-route-[0-9a-f]|page_id=route-page/);
    expect(anonList.text).toContain('href="/products/blue-mug"');
    expect(anonList.text).toContain('Blue &lt;script&gt;alert(1)&lt;/script&gt; Mug');
    expect(anonList.text).not.toContain('<script>alert');
    expect(anonList.text).not.toContain('12.75');
    expect(anonList.text).toContain('members only');
    expect(anonList.headers.get('cache-control')).toBe('private, no-store');

    const anonDetail = await get('/products/blue-mug');
    expect(anonDetail.status).toBe(200);
    expect(anonDetail.text).toContain('<strong>mug</strong>');
    // Dates read like the site's other dates; the JSON API keeps the stored time.
    expect(anonDetail.text).toContain('<dd>2027-02-01 04:30</dd>');
    expect((await send('GET', '/api/v1/models/product?slug=blue-mug')).json.data.items[0].arrives_at).toBe('2027-02-01T04:30:00.000Z');
    expect(anonDetail.text).not.toMatch(/<script>alert|onerror/);
    expect(anonDetail.text).not.toContain('12.75');

    // 4. Member: the price shows.
    const memberDetail = await get('/products/blue-mug', member);
    expect(memberDetail.text).toContain('12.75');
    expect((await get('/shop', member)).text).toContain('9.99');

    // Unknown record falls through to the theme (404), id works as well as slug.
    expect((await get('/products/nope')).status).toBe(404);
    const id = (await send('GET', '/api/v1/models/product?slug=red-cup')).json.data.items[0].id as string;
    expect((await get(`/products/${id}`)).text).toContain('Red Cup');

    // Pagination and filters from the query string; hidden fields cannot be probed by visitors.
    const paged = await route({ method: 'GET', path: '/shop/paged', action: 'list', model: 'product', pageSize: 1, sort: 'name', rules });
    expect(paged.status).toBe(201);
    const page2 = await get('/shop/paged?page=2');
    expect(page2.text).toContain('Red Cup');
    expect(page2.text).toContain('Page 2 of 2');
    expect((await get('/shop?name.like=red')).text).not.toContain('Blue');
    // A link from a newsletter or an advert opens the page like any other.
    const tracked = await get('/shop?utm_source=news&fbclid=1');
    expect(tracked.status).toBe(200);
    expect(tracked.text).toContain('Red Cup');
    expect((await get('/shop?price.gt=10')).status).toBe(400);
    expect((await get('/shop?sort=-price')).status).toBe(400);
    expect((await get('/shop?price.gt=10', member)).status).toBe(200);

    // A site view as the item template: {{{name}}} is escaped because name is not richtext.
    const viewed = await route({ method: 'GET', path: '/cards', action: 'list', model: 'product', view: 'product-card', rules });
    expect(viewed.status, JSON.stringify(viewed.json)).toBe(201);
    const cards = await get('/cards');
    expect(cards.text).toContain('class="card"');
    expect(cards.text).not.toContain('<script>alert');
  });

  it('hot-reloads on save, update and delete without a restart', async () => {
    expect((await get('/hello')).status).toBe(404);
    const created = await route({ method: 'GET', path: '/hello', action: 'redirect', target: '/shop', status: 301 });
    expect(created.status).toBe(201);
    const hello = await get('/hello');
    expect(hello.status).toBe(301);
    expect(hello.headers.get('location')).toBe('/shop');
    const id = created.json.data.id as string;
    expect((await send('PUT', `/api/v1/routes/${id}`, { method: 'GET', path: '/hello', action: 'redirect', target: '/cards', status: 302 })).status).toBe(200);
    expect((await get('/hello')).headers.get('location')).toBe('/cards');
    expect((await send('DELETE', `/api/v1/routes/${id}`)).status).toBe(200);
    expect((await get('/hello')).status).toBe(404);
  });

  it('picks up routes saved by another server (shared version)', async () => {
    await syncNoCodeRoutes(Date.now() + 10_000); // remember the current version
    expect((await get('/elsewhere')).status).toBe(404);
    // "Server B" writes the route and bumps the shared version; this server never saw the save.
    await createNoCodeRoute(getDatabase(), { method: 'GET', path: '/elsewhere', action: 'redirect', target: '/shop' }, { roleId: 'super-admin', permissions: [] });
    expect((await get('/elsewhere')).status).toBe(404);
    await getSharedState().bumpVersion('no-code-routes');
    expect(await syncNoCodeRoutes(Date.now() + 20_000)).toBe(true);
    expect((await get('/elsewhere')).status).toBe(302);
  });

  it('renders static pages, JSON APIs with CORS, cache TTL and custom headers', async () => {
    const pageRoute = await route({ method: 'GET', path: '/about-us', action: 'page', target: 'about', rules: { cacheTtl: 60 } });
    expect(pageRoute.status, JSON.stringify(pageRoute.json)).toBe(201);
    const about = await get('/about-us');
    expect(about.status).toBe(200);
    expect(about.text).toMatch(/<h1[^>]*>About/);
    // Page visibility depends on the viewer, so the TTL never makes it public.
    expect(about.headers.get('cache-control')).toBe('private, no-store');

    const api = await route({
      method: 'GET',
      path: '/feeds/featured',
      action: 'json',
      model: 'product',
      rules: { cacheTtl: 120, cors: ['https://partner.example'], headers: [{ name: 'X-Feed', value: 'products' }] },
    });
    expect(api.status, JSON.stringify(api.json)).toBe(201);
    const feed = await get('/feeds/featured', '', { Origin: 'https://partner.example' });
    expect(feed.status).toBe(200);
    expect(feed.headers.get('access-control-allow-origin')).toBe('https://partner.example');
    expect(feed.headers.get('access-control-allow-credentials')).toBeNull();
    expect(feed.headers.get('cache-control')).toBe('public, max-age=120');
    expect(feed.headers.get('x-feed')).toBe('products');
    expect(feed.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(JSON.parse(feed.text).data.items).toHaveLength(2);
    const other = await get('/feeds/featured', '', { Origin: 'https://evil.example' });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    // Signed-in requests are never publicly cacheable.
    expect((await get('/feeds/featured', member)).headers.get('cache-control')).toBe('private, no-store');

    const one = await route({ method: 'GET', path: '/feeds/product/:slug', action: 'json', model: 'product', rules: { memberFields: ['price'] } });
    expect(one.status).toBe(201);
    const anon = JSON.parse((await get('/feeds/product/red-cup')).text);
    expect(anon.data.name).toBe('Red Cup');
    expect(anon.data.price).toBeUndefined();
    expect(JSON.parse((await get('/feeds/product/red-cup', member)).text).data.price).toBe('9.99');
  });

  it('enforces login, role and login-redirect rules', async () => {
    expect((await route({ method: 'GET', path: '/members/shop', action: 'list', model: 'product', rules: { login: true } })).status).toBe(201);
    expect((await route({ method: 'GET', path: '/staff/shop', action: 'list', model: 'product', rules: { roles: ['editor'] } })).status).toBe(201);
    expect((await route({ method: 'GET', path: '/club/shop', action: 'list', model: 'product', rules: { loginRedirect: true } })).status).toBe(201);
    expect((await get('/members/shop')).status).toBe(401);
    expect((await get('/members/shop', member)).status).toBe(200);
    expect((await get('/staff/shop', member)).status).toBe(403);
    expect((await get('/staff/shop', admin)).status).toBe(200); // super-admin passes every role rule
    const club = await get('/club/shop');
    expect(club.status).toBe(302);
    expect(club.headers.get('location')).toBe('/login?next=%2Fclub%2Fshop');
    // No route shows one shelf: its name is plain text, an empty link would lead back to the list itself.
    expect((await send('POST', '/api/v1/schema/models', { slug: 'shelf', label: 'Shelf', fields: [{ name: 'name', label: 'Name', type: 'text' }] })).status).toBe(201);
    expect((await send('POST', '/api/v1/models/shelf', { name: 'Top shelf' })).status).toBe(201);
    expect((await route({ method: 'GET', path: '/shelves', action: 'list', model: 'shelf' })).status).toBe(201);
    const shelves = await get('/shelves');
    expect(shelves.text).toContain('<h2>Top shelf</h2>');
    expect(shelves.text).not.toContain('href=""');
    expect((await route({ method: 'GET', path: '/x/shop', action: 'list', model: 'product', rules: { roles: ['no-such-role'] } })).status).toBe(400);
  });

  it('enforces the rate limit rule', async () => {
    expect((await route({ method: 'GET', path: '/limited', action: 'list', model: 'product', rules: { rateLimit: 2 } })).status).toBe(201);
    expect((await get('/limited')).status).toBe(200);
    expect((await get('/limited')).status).toBe(200);
    expect((await get('/limited')).status).toBe(429);
  });

  it('form (create) routes: same-origin only, model validation, field allowlist', async () => {
    const form = await route({ method: 'POST', path: '/suggest', action: 'create', model: 'product', fields: ['name', 'slug'], target: '/shop' });
    expect(form.status, JSON.stringify(form.json)).toBe(201);
    const page = await get('/suggest');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<form method="post" action="/suggest">');
    expect(page.text).toContain('for="f-name"');
    expect(page.text).not.toContain('name="price"');

    const post = (body: string, headers: Record<string, string>) =>
      fetch(`${baseUrl}/suggest`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body });
    // No Origin/Referer, a foreign origin, or a cross-site fetch: refused even without a session cookie.
    expect((await post('name=Lamp&slug=lamp', {})).status).toBe(403);
    expect((await post('name=Lamp&slug=lamp', { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post('name=Lamp&slug=lamp', { Origin: baseUrl, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    // Validated by the model's zod schema (bad slug: model validation is 422
    // with details, task 140) and the route's field allowlist (price: 400).
    const bad = await post('name=Lamp&slug=Not%20A%20Slug', { Origin: baseUrl });
    expect(bad.status).toBe(422);
    const badHtml = await bad.text();
    expect(badHtml).toContain('role="alert"');
    expect(badHtml).toContain('class="ap-header"');
    expect(badHtml).toContain('value="Lamp"');
    expect((await post('name=Lamp&slug=lamp&price=0.01', { Origin: baseUrl })).status).toBe(400);
    const ok = await post('name=Lamp&slug=lamp', { Origin: baseUrl });
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe('/shop');
    expect((await send('GET', '/api/v1/models/product?slug=lamp')).json.data.items[0].price).toBeNull();
    // JSON posts get JSON errors.
    const json = await send('POST', '/suggest', { name: 'X', slug: 'BAD' }, '');
    expect(json.status).toBe(422);
    expect(json.json.error?.code).toBe('VALIDATION_ERROR');
  });

  it('shows pictures, links and rows as such, and takes every kind of answer from a form', async () => {
    const fields = [
      { name: 'name', label: 'Name', type: 'text', required: true },
      { name: 'about', label: 'About', type: 'richtext' },
      { name: 'starts', label: 'Starts', type: 'datetime' },
      { name: 'last_day', label: 'Last day', type: 'date' },
      { name: 'price', label: 'Price', type: 'decimal' },
      { name: 'tools', label: 'Tools', type: 'multiselect', options: ['Gloves', 'Hat'] },
      { name: 'photo', label: 'Photo', type: 'media' },
      { name: 'paper', label: 'Paper', type: 'media' },
      { name: 'site', label: 'Site', type: 'url' },
      { name: 'contact', label: 'Contact', type: 'email' },
      { name: 'contact_html', label: 'Trap', type: 'text' },
      { name: 'hours', label: 'Hours', type: 'repeater', subFields: [{ name: 'day', label: 'Day', type: 'text' }, { name: 'open', label: 'Open', type: 'boolean' }] },
    ];
    expect((await send('POST', '/api/v1/schema/models', { slug: 'workshop', label: 'Workshop', fields })).status).toBe(201);
    const made = await send('POST', '/api/v1/models/workshop', {
      name: 'Herbs "fresh"', photo: '/uploads/a.webp', paper: '/uploads/plan.pdf', site: 'https://x.example/?a=1&b=2', contact: 'anna@example.org',
      contact_html: '<img src=x onerror=alert(1)>', hours: [{ day: 'Mon <1>', open: true }],
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    for (const r of [{ action: 'show', path: '/workshops/:id' }, { action: 'list', path: '/workshops' }, { action: 'create', path: '/workshop-idea', method: 'POST' }]) {
      const res = await route({ method: 'GET', model: 'workshop', ...r });
      expect(res.status, JSON.stringify(res.json)).toBe(201);
    }
    const shown = (await get(`/workshops/${made.json.data.id}`)).text;
    expect(shown).toContain('<img src="/uploads/a.webp" alt="Herbs &quot;fresh&quot;" loading="lazy">');
    expect(shown).toContain('>plan.pdf</a>');
    expect(shown).toContain('<a href="https://x.example/?a=1&amp;b=2" rel="noopener noreferrer">');
    expect(shown).toContain('<td>Mon &lt;1&gt;</td><td>Yes</td>');
    // A text field that is called like a generated token is still only text.
    expect(shown).not.toContain('<img src=x');
    expect(shown).not.toContain('[object Object]');

    const form = (await get('/workshop-idea')).text;
    expect(form).toContain('<input type="date" id="f-last_day"');
    expect(form).toContain('<input type="checkbox" name="tools" value="Hat">');
    expect(form).toContain('Name<span aria-hidden="true"> *</span>');
    expect(form).not.toContain('name="hours"');

    const site = (await send('GET', '/api/v1/settings')).json.data;
    expect((await send('PATCH', '/api/v1/settings', { timezone: 'Asia/Tokyo' })).status).toBe(200);
    const post = (body: string) =>
      fetch(`${baseUrl}/workshop-idea`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl }, body });
    const bad = await post('name=Idea&price=abc&tools=Hat');
    const badHtml = await bad.text();
    expect(badHtml).toContain('<li>Price: ');
    expect(badHtml).toContain('value="Hat" checked');
    const ok = await post(`name=Idea&about=${encodeURIComponent('One\r\ntwo\r\n\r\nThree <you> & me')}&starts=2027-04-01T09:15&last_day=2027-04-02&tools=Hat&price=`);
    expect(ok.status).toBe(303);
    const idea = (await send('GET', '/api/v1/models/workshop?search=Idea')).json.data.items[0];
    expect(idea).toMatchObject({ about: '<p>One<br />two</p><p>Three &lt;you&gt; &amp; me</p>', starts: '2027-04-01T00:15:00.000Z', last_day: '2027-04-02', tools: ['Hat'] });
    await send('PATCH', '/api/v1/settings', { timezone: site.timezone });
  });

  it('rejects invalid, reserved, traversing and conflicting paths and unsafe rules', async () => {
    const base = { method: 'GET', action: 'list', model: 'product' };
    for (const path of ['/api/custom', '/admin/x', '/wp-json/x', '/uploads/x', '/%61pi/x', '/shop/../admin', '/./x', '/a/..', 'no-slash', '/a b', '/a?b', '/*', '/(x)', '/', '/a/:id/:id']) {
      const res = await route({ ...base, path });
      expect(res.status, path).toBe(400);
    }
    // Duplicate (also with another param name), developer route shadowed, unreachable reserved runtime match.
    expect((await route({ ...base, path: '/shop' })).status).toBe(409);
    expect((await route({ method: 'GET', path: '/products/:id', action: 'show', model: 'product' })).status).toBe(409);
    expect((await route({ ...base, path: '/dev/:x' })).json.error?.code).toBe('ROUTE_CONFLICT');
    expect((await route({ ...base, path: '/dev/thing' })).status).toBe(409);
    expect((await get('/dev/abc')).text).toBe('developer route');
    expect(patternsOverlap('/dev/*rest', '/dev/a/b')).toBe(true);
    expect(patternsOverlap('/a/:x', '/b/:x')).toBe(false);
    // A leading :param never answers for Mayo's own paths.
    expect((await route({ method: 'GET', path: '/:section/health/now', action: 'redirect', target: '/shop' })).status).toBe(201);
    expect((await get('/api/health/now')).status).not.toBe(302);
    expect((await get('/blog/health/now')).status).toBe(302);

    // Header injection and security headers.
    for (const headers of [
      [{ name: 'X-Ok', value: 'a\r\nSet-Cookie: x=1' }],
      [{ name: 'Content-Security-Policy', value: "default-src *" }],
      [{ name: 'Set-Cookie', value: 'a=1' }],
      [{ name: 'Access-Control-Allow-Origin', value: '*' }],
      [{ name: 'Bad Name', value: 'x' }],
    ]) {
      expect((await route({ ...base, path: '/hdr', rules: { headers } })).status, JSON.stringify(headers)).toBe(400);
    }
    // CORS: no wildcard, full origins only, JSON routes only.
    for (const cors of [['*'], ['https://a.example/'], ['https://a.example/path'], ['javascript:alert(1)']]) {
      expect((await route({ method: 'GET', path: '/c', action: 'json', model: 'product', rules: { cors } })).status, cors[0]).toBe(400);
    }
    expect((await route({ ...base, path: '/c2', rules: { cors: ['https://a.example'] } })).status).toBe(400);
    // Other invalid combinations.
    expect((await route({ method: 'GET', path: '/v', action: 'list', model: 'product', view: '../secret' })).status).toBe(400);
    expect((await route({ method: 'GET', path: '/v', action: 'list', model: 'nope' })).status).toBe(400);
    expect((await route({ method: 'GET', path: '/r', action: 'redirect', target: '//evil.example' })).status).toBe(400);
    expect((await route({ method: 'GET', path: '/r', action: 'redirect', target: 'javascript:alert(1)' })).status).toBe(400);
    expect((await route({ method: 'GET', path: '/f', action: 'create', model: 'product' })).status).toBe(400);
  });

  it('checks permissions on the admin API', async () => {
    expect((await send('GET', '/api/v1/routes', undefined, '')).status).toBe(401);
    expect((await send('GET', '/api/v1/routes', undefined, member)).status).toBe(403);
    expect((await route({ method: 'GET', path: '/m', action: 'redirect', target: '/' }, member)).status).toBe(403);
    // settings:manage alone cannot publish a model it cannot read.
    const role = await send('POST', '/api/v1/users/roles', { name: 'Site Manager', permissions: ['settings:manage'] });
    expect(role.status, JSON.stringify(role.json)).toBe(201);
    expect(
      (await send('POST', '/api/v1/users', { username: 'sam', email: 'sam@example.com', displayName: 'Sam', password: 'UserSecret123!', roleId: role.json.data.id })).status
    ).toBe(201);
    const sam = await login('sam', 'UserSecret123!');
    const listing = await send('GET', '/api/v1/routes', undefined, sam);
    expect(listing.status).toBe(200);
    expect(listing.json.data.models).toEqual([]);
    expect(listing.json.data.views).toEqual(['product-card']);
    expect((await route({ method: 'GET', path: '/leak', action: 'json', model: 'product' }, sam)).status).toBe(403);
    expect((await route({ method: 'GET', path: '/go', action: 'redirect', target: '/shop' }, sam)).status).toBe(201);
    const tpl = await send('GET', '/api/v1/routes/default-template?action=show&model=product');
    expect(tpl.json.data.template).toContain('{{{body}}}');
    expect(tpl.json.data.template).toContain('{{price}}');
    expect((await route({ method: 'PUT', path: '/sam/products/:id', action: 'update', model: 'product', rules: { login: true } }, sam)).status).toBe(403);
    expect((await send('GET', '/api/v1/routes/not-there/plugin.zip')).status).toBe(404);
  });

  it('update (PUT/PATCH) and delete routes: signed-in only, same-origin, zod + allowlist, JSON answers', async () => {
    // Must be limited to signed-in users or roles, and use the right method.
    expect((await route({ method: 'PUT', path: '/manage/products/:id', action: 'update', model: 'product' })).status).toBe(400);
    expect((await route({ method: 'GET', path: '/manage/products/:id', action: 'update', model: 'product', rules: { login: true } })).status).toBe(400);
    expect((await route({ method: 'DELETE', path: '/manage/products', action: 'delete', model: 'product', rules: { login: true } })).status).toBe(400);
    const upd = await route({ method: 'PATCH', path: '/manage/products/:id', action: 'update', model: 'product', fields: ['name'], rules: { roles: ['subscriber'] } });
    expect(upd.status, JSON.stringify(upd.json)).toBe(201);
    const del = await route({ method: 'DELETE', path: '/manage/products/:id', action: 'delete', model: 'product', rules: { roles: ['editor'] } });
    expect(del.status, JSON.stringify(del.json)).toBe(201);

    const write = (method: string, path: string, body: unknown, cookie: string, origin: string | null = baseUrl) =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, json: (await r.json().catch(() => ({}))) as Json }));

    expect((await write('PATCH', '/manage/products/red-cup', { name: 'Hacked' }, '')).status).toBe(401);
    expect((await write('PATCH', '/manage/products/red-cup', { name: 'Hacked' }, member, null)).status).toBe(403);
    expect((await write('PATCH', '/manage/products/red-cup', { name: 'Hacked' }, member, 'https://evil.example')).status).toBe(403);
    expect((await write('PATCH', '/manage/products/red-cup', { name: 42 }, member)).json.error?.code).toBe('VALIDATION_ERROR');
    expect((await write('PATCH', '/manage/products/red-cup', { price: '0.01' }, member)).status).toBe(400);
    expect((await write('PATCH', '/manage/products/nope', { name: 'X' }, member)).status).toBe(404);
    // PUT answers the same route.
    const ok = await write('PUT', '/manage/products/red-cup', { name: 'Red Cup v2' }, member);
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.json.data.name).toBe('Red Cup v2');
    expect(ok.json.data.price).toBe('9.99');

    expect((await write('DELETE', '/manage/products/lamp', undefined, member)).status).toBe(403); // not an editor
    expect((await write('DELETE', '/manage/products/lamp', undefined, admin, null)).status).toBe(403); // no Origin
    expect((await write('DELETE', '/manage/products/lamp', undefined, admin)).status).toBe(200);
    expect((await send('GET', '/api/v1/models/product?slug=lamp')).json.data.items).toHaveLength(0);
  });

  it('a signed-in-only update or delete route is refused on a shared model; an owner-only model may use it', async () => {
    // "Any signed-in member" on a model every member shares would let them edit or delete everyone's records.
    for (const action of ['update', 'delete'] as const) {
      const method = action === 'update' ? 'PATCH' : 'DELETE';
      const shared = await route({ method, path: `/open/${action}/:id`, action, model: 'product', rules: { login: true } });
      expect(shared.status, action).toBe(400);
      expect(JSON.stringify(shared.json.error), action).toMatch(/list the roles|owner only/i);
    }
    // Naming the roles that may do it is fine.
    expect((await route({ method: 'DELETE', path: '/roles-only/:id', action: 'delete', model: 'product', rules: { roles: ['editor'] } })).status).toBe(201);

    // An owner-only model limits every visitor to their own records, so signed-in-only is safe there.
    const notes = await send('POST', '/api/v1/schema/models', {
      slug: 'note', label: 'Note', ownerOnly: true,
      fields: [{ name: 'text', label: 'Text', type: 'text', required: true }],
    });
    expect(notes.status, JSON.stringify(notes.json)).toBe(201);
    expect((await route({ method: 'PATCH', path: '/my-notes/:id', action: 'update', model: 'note', rules: { login: true } })).status).toBe(201);
    expect((await route({ method: 'DELETE', path: '/my-notes/:id', action: 'delete', model: 'note', rules: { login: true } })).status).toBe(201);
  });

  it('redirect-if conditions: signed in, signed out, role, query parameter', async () => {
    const bad = [
      [{ when: 'role', to: '/x' }],
      [{ when: 'role', roles: ['nobody'], to: '/x' }],
      [{ when: 'query', param: 'a b', value: '1', to: '/x' }],
      [{ when: 'query', param: 'ref', to: '/x' }],
      [{ when: 'signedIn', to: '//evil.example' }],
      [{ when: 'sometimes', to: '/x' }],
    ];
    for (const redirectIf of bad) {
      expect((await route({ method: 'GET', path: '/deals', action: 'list', model: 'product', rules: { redirectIf } })).status, JSON.stringify(redirectIf)).toBe(400);
    }
    const ok = await route({
      method: 'GET',
      path: '/deals',
      action: 'list',
      model: 'product',
      rules: {
        cacheTtl: 60,
        redirectIf: [
          { when: 'query', param: 'old', value: '1', to: '/shop', status: 301 },
          { when: 'role', roles: ['subscriber'], to: '/members/shop' },
          { when: 'signedOut', to: '/login?next=%2Fdeals' },
        ],
      },
    });
    expect(ok.status, JSON.stringify(ok.json)).toBe(201);
    const old = await get('/deals?old=1');
    expect(old.status).toBe(301);
    expect(old.headers.get('location')).toBe('/shop');
    expect((await get('/deals')).headers.get('location')).toBe('/login?next=%2Fdeals');
    expect((await get('/deals', member)).headers.get('location')).toBe('/members/shop');
    const adminView = await get('/deals', admin);
    expect(adminView.status).toBe(200);
    // Depends on who is signed in, so never public even with a TTL.
    expect(adminView.headers.get('cache-control')).toBe('private, no-store');
    const signedIn = await route({ method: 'GET', path: '/join', action: 'redirect', target: '/register', rules: { redirectIf: [{ when: 'signedIn', to: '/shop' }] } });
    expect(signedIn.status).toBe(201);
    expect((await get('/join', member)).headers.get('location')).toBe('/shop');
    expect((await get('/join')).headers.get('location')).toBe('/register');
  });

  it('draws the page inside an uploaded HTML theme too', async () => {
    const zip = new AdmZip();
    zip.addFile('plain/theme.json', Buffer.from(JSON.stringify({ slug: 'plain', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('plain/index.html', Buffer.from('<!doctype html><html><body><nav>{{navigation}}</nav><main>{{content}}</main><footer>Plain theme</footer></body></html>'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'plain.zip');
    expect((await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: admin, Origin: baseUrl }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/themes/plain/activate', {})).status).toBe(200);
    try {
      const shop = await get('/shop');
      expect(shop.status).toBe(200);
      expect(shop.text).toContain('<footer>Plain theme</footer>');
      expect(shop.text).toContain('Red Cup');
      expect(shop.text).not.toMatch(/mayo-route-[0-9a-f]/);
      const locked = await get('/members/shop');
      expect(locked.status).toBe(401);
      expect(locked.text).toContain('<footer>Plain theme</footer>');
    } finally {
      await send('POST', '/api/v1/themes/default/activate', {});
    }
  });
});
