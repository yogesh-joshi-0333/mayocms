import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getModel, listModelChanges } from '../../src/server/services/schema/model-service.js';

let bump = 0;
/** Writes a site file with a fresh mtime, so the `?v=<mtime>` import is never a cache hit. */
function writeSite(dir: string, rel: string, body: string): void {
  const file = join(dir, ...rel.split('/'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  const t = new Date(Date.now() + ++bump * 2000);
  utimesSync(file, t, t);
}

const productModel = (fields: string) => `export default {
  slug: 'product',
  label: 'Products',
  publicRead: true,
  fields: [${fields}],
};
`;
const NAME = "{ name: 'name', label: 'Name', type: 'text', required: true }";
const SLUG = "{ name: 'handle', label: 'Handle', type: 'slug' }";
const PRICE = "{ name: 'price', label: 'Price', type: 'number' }";

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('F10/F12: models/ files, hot reload and WordPress-style model endpoints', () => {
  let siteDir: string;
  let dbPath: string;
  let server: Server;
  let baseUrl = '';
  let cookie = '';
  const logs: string[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const logger = pino({ level: 'info' }, { write: (line: string) => void logs.push(line) });
  const send = (method: string, path: string, body?: unknown, withCookie = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(withCookie && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const start = async () => {
    server?.close();
    const app = await createApp({ logger });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-mfiles-'));
    dbPath = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = dbPath;
    resetRateLimiters();
    writeSite(siteDir, 'models/product.ts', productModel([NAME, SLUG, PRICE].join(', ')));
    writeSite(siteDir, 'routes.ts', "export default [{ method: 'GET', path: '/hello', controller: 'HelloController.index' }];\n");
    writeSite(siteDir, 'controllers/HelloController.ts', "export default { index: () => 'version one' };\n");
    await start();
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Files',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' })).headers.get('set-cookie') ?? '').split(';')[0]!;
    // Installed now: the next start syncs models/.
    await start();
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

  it('creates models from models/*.ts at startup as code-owned, read-only in the admin API', async () => {
    const model = await getModel(getDatabase(), 'product');
    expect(model?.file).toBe('models/product.ts');
    expect(model?.fields.map((f) => f.name)).toEqual(['name', 'handle', 'price']);
    expect((await listModelChanges(getDatabase(), 'product'))[0]?.appliedBy).toBe('models/');

    const list = (await (await send('GET', '/api/v1/schema/models')).json()) as { data: { items: Array<{ slug: string; file?: string }> } };
    expect(list.data.items.find((m) => m.slug === 'product')?.file).toBe('models/product.ts');
    const put = await send('PUT', '/api/v1/schema/models/product', { slug: 'product', label: 'X', publicRead: true, fields: [] });
    expect(put.status).toBe(409);
    expect(((await put.json()) as { error: { code: string } }).error.code).toBe('CODE_OWNED');
    expect((await send('DELETE', '/api/v1/schema/models/product?confirm=true')).status).toBe(409);

    // Unchanged file on the next start: no new change row.
    await start();
    expect(await listModelChanges(getDatabase(), 'product')).toHaveLength(1);
  });

  it('serves model records at /wp-json/wp/v2/<model> with WordPress fields and pagination headers', async () => {
    for (const [name, handle] of [['Red Shirt', 'red-shirt'], ['Blue <Hat>', 'blue-hat'], ['Green Sock', 'green-sock']]) {
      expect((await send('POST', '/api/v1/models/product', { name, handle, price: 5 })).status).toBe(201);
    }
    const res = await send('GET', '/wp-json/wp/v2/product?per_page=2&page=1', undefined, false);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-wp-total')).toBe('3');
    expect(res.headers.get('x-wp-totalpages')).toBe('2');
    const items = (await res.json()) as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(Object.keys(items[0]!)).toEqual(expect.arrayContaining(['id', 'date', 'modified', 'slug', 'title', 'fields']));

    const one = (await (await send('GET', '/wp-json/wp/v2/product/blue-hat', undefined, false)).json()) as Record<string, unknown>;
    for (const k of ['date', 'date_gmt', 'modified', 'modified_gmt']) expect(one[k]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    expect(one.slug).toBe('blue-hat');
    expect(one.title).toEqual({ rendered: 'Blue &lt;Hat&gt;' });
    expect(one.fields).toMatchObject({ name: 'Blue <Hat>', handle: 'blue-hat', price: 5 });
    expect((await send('GET', '/wp-json/wp/v2/product/nope', undefined, false)).status).toBe(404);

    // Private model: anonymous refused, admin (model read permission) allowed.
    expect((await send('POST', '/api/v1/schema/models', { slug: 'secret', label: 'Secret', fields: [{ name: 'title', label: 'Title', type: 'text' }] })).status).toBe(201);
    await send('POST', '/api/v1/models/secret', { title: 'Hidden' });
    expect((await send('GET', '/wp-json/wp/v2/secret', undefined, false)).status).toBe(401);
    const mine = (await (await send('GET', '/wp-json/wp/v2/secret')).json()) as Array<{ title: { rendered: string } }>;
    expect(mine.map((r) => r.title.rendered)).toEqual(['Hidden']);

    // Core routes keep working, and WordPress names are refused as model slugs.
    expect(Array.isArray(await (await send('GET', '/wp-json/wp/v2/posts', undefined, false)).json())).toBe(true);
    const bad = await send('POST', '/api/v1/schema/models', { slug: 'comments', label: 'C', fields: [] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { message: string } }).error.message).toMatch(/WordPress REST API name/);
  });

  it('holds back destructive file changes until models:sync --confirm, which backs up first', async () => {
    writeSite(siteDir, 'models/product.ts', productModel([NAME, SLUG].join(', ')));
    logs.length = 0;
    await start();
    expect((await getModel(getDatabase(), 'product'))?.fields.map((f) => f.name)).toEqual(['name', 'handle', 'price']);
    expect(logs.join('\n')).toMatch(/models\/product\.ts: model \\"product\\" has changes that can delete data.*Remove field \\"price\\".*models:sync --confirm/);

    const out = await runCli(['models:sync', '--confirm'], { baseDir: siteDir, dbPath });
    expect(out).toMatch(/applied product/);
    expect((await getModel(getDatabase(), 'product'))?.fields.map((f) => f.name)).toEqual(['name', 'handle']);
    const changes = await listModelChanges(getDatabase(), 'product');
    expect(changes.at(-1)?.backup).toMatch(/^mayo-before-model-product/);
  });

  it('hot reloads controllers and models/ in development, keeping the old router when a file is broken', async () => {
    expect(await (await send('GET', '/hello')).text()).toBe('version one');

    writeSite(siteDir, 'controllers/HelloController.ts', "export default { index: () => 'version two' };\n");
    expect(await waitFor(async () => (await send('GET', '/hello')).text(), (t) => t === 'version two')).toBe('version two');

    logs.length = 0;
    writeSite(siteDir, 'controllers/HelloController.ts', 'export default { index: () => ;\n');
    await waitFor(async () => logs.join(''), (l) => l.includes('keeping the previous version'));
    expect(logs.join('')).toContain('keeping the previous version');
    expect(await (await send('GET', '/hello')).text()).toBe('version two');

    // A new field in a model file is applied without a restart.
    writeSite(siteDir, 'models/product.ts', productModel([NAME, SLUG, "{ name: 'color', label: 'Color', type: 'text' }"].join(', ')));
    const fields = await waitFor(
      async () => (await getModel(getDatabase(), 'product'))?.fields.map((f) => f.name),
      (f) => f?.includes('color') === true
    );
    expect(fields).toEqual(['name', 'handle', 'color']);
  });

  it('make:model <Name> --file writes models/<name>.ts using defineModel', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-mfile-cli-'));
    try {
      expect(await runCli(['make:model', 'BlogAuthor', '--file', '--fields', 'name:text!,bio:richtext', '--public'], { baseDir: dir })).toMatch(/Created/);
      const body = readFileSync(join(dir, 'models', 'blog_author.ts'), 'utf8');
      expect(body).toContain("import { defineModel } from 'mayocms';");
      expect(body).toContain('"slug": "blog_author"');
      expect(body).toContain('"publicRead": true');
      expect(body).toContain('"type": "richtext"');
      await expect(runCli(['make:model', 'BlogAuthor', '--file'], { baseDir: dir })).rejects.toThrow(/already exists/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
