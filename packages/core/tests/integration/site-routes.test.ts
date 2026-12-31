import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { loadSiteRoutes, renderView } from '../../src/server/site-app.js';

function writeSite(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const file = join(dir, ...rel.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
}

const SITE_FILES: Record<string, string> = {
  'routes.ts': `const routes: Array<{ method: string; path: string; controller: string; middleware?: string[] }> = [
  { method: 'GET', path: '/products/:slug', controller: 'ProductController.show' },
  { method: 'GET', path: '/latest', controller: 'ProductController.latest' },
  { method: 'GET', path: '/members-area', controller: 'ProductController.me', middleware: ['member'] },
  { method: 'GET', path: '/my-account', controller: 'ProductController.me', middleware: ['auth'] },
  { method: 'GET', path: '/editors', controller: 'ProductController.me', middleware: ['role:editor'] },
  { method: 'GET', path: '/vip', controller: 'misc.vip', middleware: ['requireVip'] },
  { method: 'post', path: '/orders', controller: 'misc.order', middleware: ['auth'] },
  { method: 'GET', path: '/p/:first', controller: 'misc.pass' },
  { method: 'GET', path: '/p/:second', controller: 'misc.second' },
  { method: 'GET', path: '/:anything', controller: 'misc.catchAll' },
];
export default routes;
`,
  'controllers/ProductController.ts': `interface Ctx { params: Record<string, string>; theme: any; viewer: unknown; user: { username: string } | null;
  render: (v: string, d?: Record<string, unknown>) => void; json: (d: unknown) => void }
export default class ProductController {
  private label = 'Product';
  show(ctx: Ctx) {
    ctx.render('product/show', { label: this.label, slug: ctx.params.slug, trusted: '<b>bold</b>', missing: null });
  }
  async latest(ctx: Ctx) {
    const posts = await ctx.theme.getPosts({ limit: 5, viewer: ctx.viewer });
    return { count: posts.length, first: posts[0]?.title ?? null };
  }
  me(ctx: Ctx) {
    return { user: ctx.user?.username };
  }
}
`,
  'controllers/misc.mjs': `export default {
  vip: () => 'vip page',
  order: (ctx) => ctx.json({ ordered: ctx.body.item }, 201),
  pass: () => undefined,
  second: (ctx) => ctx.params,
  catchAll: (ctx) => (ctx.params.anything === 'fallthrough' ? undefined : 'catch-all ' + ctx.params.anything),
};
`,
  'middleware/requireVip.ts': `export default async function requireVip(ctx: { req: { get: (h: string) => string | undefined }; json: (d: unknown, s: number) => void }, next: () => Promise<void>) {
  if (ctx.req.get('x-vip') !== 'yes') return ctx.json({ error: 'not vip' }, 403);
  await next();
}
`,
  'views/product/show.html': '<h1>{{label}}: {{ slug }}</h1><div>{{{trusted}}}</div><p>[{{missing}}]</p>',
};

describe('F10: developer routes, controllers, middleware and views', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-mvc-'));
    writeSite(siteDir, SITE_FILES);
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'MVC',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    expect(
      (await send('POST', '/api/v1/content/post', { title: 'First', slug: 'first', status: 'published' }, {
        Cookie: ((await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' })).headers.get('set-cookie') ?? '').split(';')[0]!,
      })).status
    ).toBe(201);
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('renders views with escaped params, raw {{{ }}} and the theme data API', async () => {
    const res = await send('GET', '/products/%3Cscript%3E');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(await res.text()).toBe('<h1>Product: &lt;script&gt;</h1><div><b>bold</b></div><p>[]</p>');

    const latest = await send('GET', '/latest');
    expect(await latest.json()).toMatchObject({ first: 'First' });
  });

  it('applies built-in auth, member and role middleware', async () => {
    expect((await send('GET', '/my-account')).status).toBe(401);
    const anon = await send('GET', '/members-area');
    expect(anon.status).toBe(302);
    expect(anon.headers.get('location')).toBe('/login?next=%2Fmembers-area');

    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    for (const path of ['/my-account', '/members-area', '/editors']) {
      const res = await send('GET', path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(await res.json()).toEqual({ user: 'admin' });
    }
  });

  it('runs site middleware from middleware/', async () => {
    expect((await send('GET', '/vip')).status).toBe(403);
    const ok = await send('GET', '/vip', undefined, { 'x-vip': 'yes' });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('vip page');
  });

  it('keeps the CSRF origin check on developer POST routes', async () => {
    expect((await send('POST', '/orders', { item: 'mug' }, { Origin: 'https://evil.example' })).status).toBe(403);
    const ok = await send('POST', '/orders', { item: 'mug' });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ ordered: 'mug' });
  });

  it('never shadows Mayo paths and falls through when a controller returns nothing', async () => {
    expect(await (await send('GET', '/something')).text()).toBe('catch-all something');
    const health = await send('GET', '/api/v1/health');
    expect(health.headers.get('content-type')).toContain('application/json');
    expect((await send('GET', '/robots.txt')).headers.get('content-type')).toContain('text/plain');
    expect(await (await send('GET', '/fallthrough')).text()).not.toContain('catch-all');
    expect(await (await send('GET', '/p/x')).json()).toEqual({ second: 'x' });
  });
});

describe('F10: routes.ts mistakes fail at startup with a clear message', () => {
  const dirs: string[] = [];
  const site = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-mvc-bad-'));
    dirs.push(dir);
    writeSite(dir, { 'controllers/Home.mjs': 'export default { index: () => "hi" };\n', ...files });
    return dir;
  };
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it('returns null without routes and loads a valid table', async () => {
    expect(await loadSiteRoutes(site({}))).toBeNull();
    expect(await loadSiteRoutes(site({ 'routes.mjs': `export default [{ method: 'GET', path: '/', controller: 'Home.index' }];` }))).not.toBeNull();
  });

  it.each([
    ['/admin/x', 'Home.index', [], /reserved by Mayo/],
    ['/api/v1/hello', 'Home.index', [], /reserved by Mayo/],
    ['/wp-json', 'Home.index', [], /reserved by Mayo/],
    ['/setup', 'Home.index', [], /reserved by Mayo/],
    ['/account', 'Home.index', [], /reserved by Mayo/],
    ['/x', 'Missing.index', [], /controllers\/Missing\.ts \(or \.js\/\.mjs\) not found/],
    ['/x', 'Home.nope', [], /has no "nope" function/],
    ['/x', '../evil.index', [], /must look like "ProductController\.show"/],
    ['/x', 'Home.index', ['nope'], /middleware\/nope\.ts \(or \.js\/\.mjs\) not found/],
    ['/x', 'Home.index', ['../../evil'], /invalid middleware name/],
    ['no-slash', 'Home.index', [], /must start with "\/"/],
  ])('rejects path %s controller %s middleware %j', async (path, controller, middleware, error) => {
    const dir = site({ 'routes.mjs': `export default [${JSON.stringify({ method: 'GET', path, controller, middleware })}];` });
    await expect(loadSiteRoutes(dir)).rejects.toThrow(error);
  });

  it('rejects a routes file that does not export an array', async () => {
    await expect(loadSiteRoutes(site({ 'routes.mjs': 'export default {};' }))).rejects.toThrow(/must be an array/);
  });

  it('renderView only reads own properties', () => {
    expect(renderView('{{a.b}}|{{constructor}}|{{a.toString}}', { a: { b: '<x>' } })).toBe('&lt;x&gt;||');
  });
});
