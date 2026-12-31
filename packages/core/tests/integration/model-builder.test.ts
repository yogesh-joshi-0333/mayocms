import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { runCli } from '../../src/server/cli.js';
import { getModelRecord, getModelRecords } from '../../src/server/theme-api.js';
import { readBackupFile } from '../helpers/backup.js';

// Runs on SQLite by default, and on PostgreSQL or MySQL when DATABASE_CLIENT=postgres|mysql and DATABASE_URL
// are set (tests/setup/server-database.ts gives the app a fresh database).
const serverEngine =
  (process.env.DATABASE_CLIENT === 'postgres' || process.env.DATABASE_CLIENT === 'mysql') && process.env.DATABASE_URL
    ? process.env.DATABASE_CLIENT
    : null;
const onPostgres = serverEngine === 'postgres';
const onMysql = serverEngine === 'mysql';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses in assertions
type Json = { success: boolean; data?: any; meta?: any; error?: { code: string; message: string; details?: any } };

describe(`F12 Model Builder (${onPostgres ? 'PostgreSQL' : onMysql ? 'MySQL' : 'SQLite'})`, () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let admin = '';
  let reader = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, url: process.env.DATABASE_URL, mysqlFlag: process.env.MAYO_EXPERIMENTAL_MYSQL };

  const send = async (method: string, path: string, body?: unknown, cookie = admin) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const login = async (user: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: user, password }),
    });
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-models-'));
    process.env.MAYO_SITE_DIR = site;
    if (onMysql) process.env.MAYO_EXPERIMENTAL_MYSQL = '1';
    if (!serverEngine) process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');

    // A developer controller that reads models through ctx.models (F10 + F12).
    mkdirSync(join(site, 'controllers'), { recursive: true });
    writeFileSync(
      join(site, 'routes.ts'),
      `export default [{ method: 'GET', path: '/catalog/:model', controller: 'CatalogController.index' }];\n`
    );
    writeFileSync(
      join(site, 'controllers', 'CatalogController.mjs'),
      `export default { async index(ctx) { return { items: await ctx.models.list(ctx.params.model, { sort: 'name' }) }; } };\n`
    );

    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const databaseUrl = serverEngine ? process.env.DATABASE_URL : undefined;

    const install = await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Models',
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
  });

  afterAll(async () => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    if (prev.url === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prev.url;
    if (prev.mysqlFlag === undefined) delete process.env.MAYO_EXPERIMENTAL_MYSQL;
    else process.env.MAYO_EXPERIMENTAL_MYSQL = prev.mysqlFlag;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const ids: Record<string, string> = {};

  it('rejects injection attempts and reserved names in model and field names', async () => {
    const attempts = [
      { slug: 'x"; DROP TABLE users; --', label: 'X', fields: [] },
      { slug: 'users', label: 'X', fields: [{ name: 'a" TEXT); DROP TABLE users; --', label: 'A', type: 'text' }] },
      { slug: 'ok_model', label: 'X', fields: [{ name: 'select', label: 'A', type: 'text' }] },
      { slug: 'ok_model', label: 'X', fields: [{ name: 'id', label: 'A', type: 'text' }] },
      { slug: 'ok_model', label: 'X', fields: [{ name: 'c', label: 'C', type: 'belongsTo', target: 'users"--' }] },
      { slug: 'ok_model', label: 'X', fields: [{ name: 'c', label: 'C', type: 'belongsTo', target: 'nonexistent' }] },
      { slug: 'Table', label: 'X', fields: [] },
      { slug: 'a'.repeat(25), label: 'X', fields: [] },
    ];
    for (const body of attempts) {
      const res = await send('POST', '/api/v1/schema/models', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    // users table untouched, admin can still sign in.
    expect(await login('admin', 'SuperSecret123!')).not.toBe('');
    expect((await send('GET', '/api/v1/schema/models')).json.data.items).toEqual([]);
  });

  it('creates models with real tables, relations and per-model permissions', async () => {
    const category = await send('POST', '/api/v1/schema/models', {
      slug: 'category',
      label: 'Category',
      publicRead: true,
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true, unique: true },
        { name: 'slug', label: 'Slug', type: 'slug', required: true, unique: true },
      ],
    });
    expect(category.status, JSON.stringify(category.json)).toBe(201);
    expect((await send('POST', '/api/v1/schema/models', { slug: 'tag', label: 'Tag', fields: [{ name: 'name', label: 'Name', type: 'text' }] })).status).toBe(201);
    const product = await send('POST', '/api/v1/schema/models', {
      slug: 'product',
      label: 'Product',
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true, min: 2, max: 50 },
        { name: 'sku', label: 'SKU', type: 'text', pattern: '^[A-Z]{3}-\\d+$', unique: true },
        { name: 'price', label: 'Price', type: 'decimal', min: 0 },
        { name: 'stock', label: 'Stock', type: 'number', min: 0 },
        { name: 'active', label: 'Active', type: 'boolean' },
        { name: 'released', label: 'Released', type: 'datetime' },
        { name: 'size', label: 'Size', type: 'select', options: ['s', 'm', 'l'] },
        { name: 'image', label: 'Image', type: 'media' },
        { name: 'meta', label: 'Meta', type: 'json' },
        { name: 'contact', label: 'Contact', type: 'email' },
        { name: 'website', label: 'Website', type: 'url' },
        { name: 'body', label: 'Body', type: 'richtext' },
        { name: 'category', label: 'Category', type: 'belongsTo', target: 'category' },
        { name: 'tags', label: 'Tags', type: 'manyToMany', target: 'tag' },
      ],
    });
    expect(product.status, JSON.stringify(product.json)).toBe(201);
    expect(product.json.data.fields.every((f: { id: string }) => typeof f.id === 'string')).toBe(true);
    expect((await send('POST', '/api/v1/schema/models', { slug: 'product', label: 'Again', fields: [] })).status).toBe(409);

    const list = await send('GET', '/api/v1/schema/models');
    expect(list.json.data.items.map((m: { slug: string }) => m.slug)).toEqual(['category', 'product', 'tag']);

    // Permissions appear in the roles editor.
    const roles = await send('GET', '/api/v1/users/roles');
    const permIds = roles.json.data.availablePermissions.map((p: { id: string }) => p.id);
    expect(permIds).toEqual(expect.arrayContaining(['model:product:read', 'model:product:create', 'model:product:update', 'model:product:delete']));
    expect(roles.json.data.items.find((r: { id: string }) => r.id === 'admin').permissions).toContain('model:product:delete');

    const changes = await send('GET', '/api/v1/schema/models/product/changes');
    expect(changes.json.data.items).toHaveLength(1);
    const change = changes.json.data.items[0];
    expect(change.statements).toContain(onMysql ? 'CREATE TABLE `m_product`' : 'CREATE TABLE "m_product"');
    expect(change.hash).toBe(createHash('sha256').update(change.statements).digest('hex'));
    expect(change.appliedBy).toBe('admin');
  });

  it('validates and stores records (REST CRUD, relations, unique)', async () => {
    const cat = await send('POST', '/api/v1/models/category', { name: 'Shoes', slug: 'shoes' });
    expect(cat.status, JSON.stringify(cat.json)).toBe(201);
    ids.shoes = cat.json.data.id;
    ids.hats = (await send('POST', '/api/v1/models/category', { name: 'Hats', slug: 'hats' })).json.data.id;
    ids.red = (await send('POST', '/api/v1/models/tag', { name: 'red' })).json.data.id;
    ids.blue = (await send('POST', '/api/v1/models/tag', { name: 'blue' })).json.data.id;

    const dupe = await send('POST', '/api/v1/models/category', { name: 'Shoes', slug: 'shoes-2' });
    expect(dupe.status).toBe(409);
    expect(dupe.json.error!.details[0].path).toBe('name');

    const created = await send('POST', '/api/v1/models/product', {
      name: 'Runner',
      sku: 'RUN-1',
      price: '49.90',
      stock: 3,
      active: true,
      released: '2026-05-01T10:00:00Z',
      size: 'm',
      image: 'media-1',
      meta: { colour: 'red', sizes: [40, 41] },
      contact: 'shop@example.com',
      website: 'https://example.com',
      body: '<p>Fast</p><script>alert(1)</script><img src=x onerror=alert(1)>',
      category: ids.shoes,
      tags: [ids.red, ids.blue, ids.red],
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const p = created.json.data;
    ids.runner = p.id;
    expect(p).toMatchObject({
      name: 'Runner',
      price: expect.stringMatching(/^49\.90?$/),
      stock: 3,
      active: true,
      released: '2026-05-01T10:00:00.000Z',
      meta: { colour: 'red', sizes: [40, 41] },
      category: ids.shoes,
    });
    expect([...p.tags].sort()).toEqual([ids.red, ids.blue].sort());
    expect(p.body).toBe('<p>Fast</p>');

    ids.walker = (await send('POST', '/api/v1/models/product', { name: 'Walker', price: 10, stock: 0, active: false, category: ids.shoes, tags: [ids.blue] })).json.data.id;
    ids.cap = (await send('POST', '/api/v1/models/product', { name: 'Cap', price: 5, category: ids.hats })).json.data.id;

    const bad = await send('POST', '/api/v1/models/product', {
      name: 'x',
      sku: 'bad',
      price: -1,
      size: 'xl',
      contact: 'not-an-email',
      website: 'javascript:alert(1)',
      category: 'missing',
      extra: 1,
    });
    expect(bad.status).toBe(422);
    const paths = bad.json.error!.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['name', 'sku', 'price', 'size', 'contact', 'website']));
    expect((await send('POST', '/api/v1/models/product', { name: 'Okay', category: 'missing' })).json.error!.details[0].path).toBe('category');
    expect((await send('POST', '/api/v1/models/product', {})).status).toBe(422); // name required
    expect((await send('POST', '/api/v1/models/product', { name: 'Twin', sku: 'RUN-1' })).status).toBe(409);

    const updated = await send('PATCH', `/api/v1/models/product/${ids.walker}`, { stock: 7, tags: [] });
    expect(updated.status).toBe(200);
    expect(updated.json.data).toMatchObject({ name: 'Walker', stock: 7, tags: [] });
    expect((await send('PATCH', `/api/v1/models/product/${ids.walker}`, { name: null })).status).toBe(422);
    expect((await send('PATCH', '/api/v1/models/product/nope', { stock: 1 })).status).toBe(404);
  });

  it('lists with filters, search, sort and pagination; hasMany on the inverse side', async () => {
    const q = async (query: string) => (await send('GET', `/api/v1/models/product?${query}`)).json.data;
    expect((await q('sort=name')).items.map((r: { name: string }) => r.name)).toEqual(['Cap', 'Runner', 'Walker']);
    expect((await q('sort=-price')).items.map((r: { name: string }) => r.name)).toEqual(['Runner', 'Walker', 'Cap']);
    expect((await q('price.gte=6&sort=name')).items.map((r: { name: string }) => r.name)).toEqual(['Runner', 'Walker']);
    expect((await q(`category=${ids.hats}`)).items.map((r: { name: string }) => r.name)).toEqual(['Cap']);
    expect((await q(`tags=${ids.red}`)).items.map((r: { name: string }) => r.name)).toEqual(['Runner']);
    expect((await q('active=true')).items.map((r: { name: string }) => r.name)).toEqual(['Runner']);
    expect((await q('search=RUN')).items.map((r: { name: string }) => r.name)).toEqual(['Runner']);
    expect((await q('name.like=alk')).items.map((r: { name: string }) => r.name)).toEqual(['Walker']);
    const page = await q('sort=name&limit=2&page=2');
    expect(page.items.map((r: { name: string }) => r.name)).toEqual(['Walker']);
    expect(page.pagination).toEqual({ total: 3, page: 2, limit: 2, totalPages: 2, nextCursor: null });

    for (const badQuery of ['sort=meta', 'nope=1', 'price.gte=abc', 'name.drop=1', 'sort=name;DROP TABLE users']) {
      expect((await send('GET', `/api/v1/models/product?${badQuery}`)).status, badQuery).toBe(400);
    }

    const shoes = await send('GET', `/api/v1/models/category/shoes?include=related`);
    expect(shoes.status).toBe(200);
    expect([...shoes.json.data._related.product.category].sort()).toEqual([ids.runner, ids.walker].sort());
  });

  it('enforces per-role permissions and public read', async () => {
    // Anonymous: category is public, product is not; nobody anonymous may write.
    expect((await send('GET', '/api/v1/models/category', undefined, '')).status).toBe(200);
    expect((await send('GET', '/api/v1/models/product', undefined, '')).status).toBe(401);
    expect((await send('POST', '/api/v1/models/category', { name: 'X', slug: 'x' }, '')).status).toBe(401);
    expect((await send('GET', '/api/v1/models/unknown', undefined, '')).status).toBe(404);

    const role = await send('POST', '/api/v1/users/roles', { name: 'Catalog Reader', permissions: ['model:product:read'] });
    expect(role.status, JSON.stringify(role.json)).toBe(201);
    expect(
      (await send('POST', '/api/v1/users', { username: 'reader', email: 'reader@example.com', displayName: 'Reader', password: 'UserSecret123!', roleId: role.json.data.id })).status
    ).toBe(201);
    reader = await login('reader', 'UserSecret123!');
    expect((await send('GET', '/api/v1/models/product', undefined, reader)).status).toBe(200);
    expect((await send('POST', '/api/v1/models/product', { name: 'Nope' }, reader)).status).toBe(403);
    expect((await send('DELETE', `/api/v1/models/product/${ids.cap}`, undefined, reader)).status).toBe(403);
    expect((await send('GET', '/api/v1/models/tag', undefined, reader)).status).toBe(403);
    const visible = (await send('GET', '/api/v1/models', undefined, reader)).json.data.items.map((m: { slug: string }) => m.slug);
    expect(visible).toEqual(['category', 'product']);
    // Model definitions are admin-only.
    expect((await send('GET', '/api/v1/schema/models', undefined, reader)).status).toBe(403);
    expect((await send('POST', '/api/v1/schema/models', { slug: 'evil', label: 'E', fields: [] }, reader)).status).toBe(403);

    // CSRF: cookie-authenticated write from another origin is refused.
    const csrf = await fetch(`${baseUrl}/api/v1/models/tag`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: admin },
      body: JSON.stringify({ name: 'csrf' }),
    });
    expect(csrf.status).toBe(403);
  });

  it('exposes models read-only to the theme API and controllers, respecting read permission', async () => {
    expect((await getModelRecords('category', { sort: 'name' })).map((r) => r.name)).toEqual(['Hats', 'Shoes']);
    expect(await getModelRecords('product')).toEqual([]); // not public
    expect(await getModelRecords('nope')).toEqual([]);
    expect((await getModelRecords('product', { viewer: { cookie: reader }, filters: { 'price.lt': '6' } })).map((r) => r.name)).toEqual(['Cap']);
    const shoes = await getModelRecord('category', 'shoes');
    expect(shoes?.id).toBe(ids.shoes);
    expect(await getModelRecord('product', ids.runner!)).toBeNull();
    expect((await getModelRecord('product', ids.runner!, { user: { roleId: 'super-admin', permissions: [] } }))?.name).toBe('Runner');

    const anon = await fetch(`${baseUrl}/catalog/category`);
    expect(((await anon.json()) as { items: Array<{ name: string }> }).items.map((r) => r.name)).toEqual(['Hats', 'Shoes']);
    const hidden = await fetch(`${baseUrl}/catalog/product`);
    expect(((await hidden.json()) as { items: unknown[] }).items).toEqual([]);
    const signedIn = await fetch(`${baseUrl}/catalog/product`, { headers: { Cookie: reader } });
    expect(((await signedIn.json()) as { items: unknown[] }).items).toHaveLength(3);
  });

  it('refuses unsafe schema changes and rolls back failed DDL', async () => {
    const def = (await send('GET', '/api/v1/schema/models/product')).json.data;
    const typeChange = await send('PUT', '/api/v1/schema/models/product', {
      ...def,
      fields: def.fields.map((f: { name: string }) => (f.name === 'stock' ? { ...f, type: 'text' } : f)),
    });
    // Safe type conversion (task 149) is destructive: without confirm it refuses.
    expect(typeChange.status).toBe(409);
    expect(typeChange.json.error!.code).toBe('CONFIRMATION_REQUIRED');

    // Making "category" unique fails (Runner and Walker share one); the whole change rolls back.
    const failing = await send('PUT', '/api/v1/schema/models/product', {
      ...def,
      fields: [...def.fields.map((f: { name: string }) => (f.name === 'category' ? { ...f, unique: true } : f)), { name: 'extra', label: 'Extra', type: 'text' }],
    });
    expect(failing.status).toBe(409);
    expect(failing.json.error!.code).toBe('SCHEMA_CHANGE_FAILED');
    const after = (await send('GET', '/api/v1/schema/models/product')).json.data;
    expect(after.fields.map((f: { name: string }) => f.name)).not.toContain('extra');
    expect((await send('POST', '/api/v1/models/product', { name: 'Probe', extra: 'x' })).status).toBe(422);
  });

  it('requires confirmation with impact, backs up, then removes and renames fields', async () => {
    const def = (await send('GET', '/api/v1/schema/models/product')).json.data;
    const next = {
      ...def,
      fields: def.fields
        .filter((f: { name: string }) => f.name !== 'stock')
        .map((f: { name: string }) => (f.name === 'name' ? { ...f, name: 'title', label: 'Title' } : f))
        .concat([{ name: 'note', label: 'Note', type: 'text' }]),
    };
    const ask = await send('PUT', '/api/v1/schema/models/product', next);
    expect(ask.status).toBe(409);
    expect(ask.json.error!.code).toBe('CONFIRMATION_REQUIRED');
    expect(ask.json.error!.details.impact).toEqual([
      { description: 'Remove field "stock"', rowsAffected: 2 },
      { description: 'Rename field "name" to "title"', rowsAffected: 3 },
    ]);
    expect((await send('GET', `/api/v1/models/product/${ids.runner}`)).json.data.stock).toBe(3); // nothing changed yet

    const done = await send('PUT', '/api/v1/schema/models/product', { ...next, confirm: true });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    expect(done.json.data.backup).toMatch(serverEngine ? /^mayo-before-model-product-.*\.json\.gz$/ : /^mayo-before-model-product-.*\.db$/);
    expect(existsSync(join(site, 'data', 'backups', done.json.data.backup))).toBe(true);
    if (serverEngine) {
      // A full logical backup: every table, the model's old columns included.
      const dump = readBackupFile(join(site, 'data', 'backups', done.json.data.backup));
      expect(dump.header.dialect).toBe(serverEngine);
      expect(dump.data.runtime.m_product).toHaveLength(3);
      expect(dump.data.runtime.m_product!.every((r) => 'stock' in r)).toBe(true);
      expect(dump.data.core.users!.length).toBeGreaterThan(0);
    }

    const runner = (await send('GET', `/api/v1/models/product/${ids.runner}`)).json.data;
    expect(runner.title).toBe('Runner');
    expect(runner).not.toHaveProperty('stock');
    expect(runner).not.toHaveProperty('name');
    expect(runner.note).toBeNull();
  });

  it('renames a model (data, relations and permissions follow) and deletes models safely', async () => {
    const def = (await send('GET', '/api/v1/schema/models/category')).json.data;
    const ask = await send('PUT', '/api/v1/schema/models/category', { ...def, slug: 'section', label: 'Section' });
    expect(ask.status).toBe(409);
    expect(ask.json.error!.details.impact).toEqual([{ description: 'Rename model "category" to "section" (API paths and permissions change)', rowsAffected: 2 }]);
    expect((await send('PUT', '/api/v1/schema/models/category', { ...def, slug: 'section', label: 'Section', confirm: true })).status).toBe(200);

    expect((await send('GET', '/api/v1/models/category', undefined, '')).status).toBe(404);
    expect((await send('GET', '/api/v1/models/section/shoes', undefined, '')).json.data.id).toBe(ids.shoes);
    const product = (await send('GET', '/api/v1/schema/models/product')).json.data;
    expect(product.fields.find((f: { name: string }) => f.name === 'category').target).toBe('section');
    // Foreign key follows the renamed table: a new product can point at a section.
    expect((await send('POST', '/api/v1/models/product', { title: 'Boot', category: ids.shoes })).status).toBe(201);
    const roles = await send('GET', '/api/v1/users/roles');
    const permIds = roles.json.data.availablePermissions.map((p: { id: string }) => p.id);
    expect(permIds).toContain('model:section:read');
    expect(permIds).not.toContain('model:category:read');

    expect((await send('DELETE', '/api/v1/schema/models/section?confirm=true')).json.error!.code).toBe('MODEL_IN_USE');
    const askDelete = await send('DELETE', '/api/v1/schema/models/product');
    expect(askDelete.status).toBe(409);
    expect(askDelete.json.error!.details.impact[0].rowsAffected).toBe(4);
    expect((await send('DELETE', '/api/v1/schema/models/product?confirm=true')).status).toBe(200);
    expect((await send('GET', '/api/v1/models/product')).status).toBe(404);
    expect((await send('DELETE', '/api/v1/schema/models/section?confirm=true')).status).toBe(200);
    // The tag model (target of the removed many-to-many) is free again.
    expect((await send('GET', '/api/v1/models/tag')).json.data.pagination.total).toBe(2);
    const permsAfter = (await send('GET', '/api/v1/users/roles')).json.data.availablePermissions.map((p: { id: string }) => p.id);
    expect(permsAfter.filter((p: string) => p.startsWith('model:product:'))).toEqual([]);
    // A model can be created again under a freed name (no leftover index names).
    expect((await send('POST', '/api/v1/schema/models', { slug: 'category', label: 'Category', fields: [{ name: 'name', label: 'Name', type: 'text', unique: true }] })).status).toBe(201);
  });

  it('make:model --table and generate:types work from the CLI', async () => {
    const dbPath = process.env.DATABASE_PATH;
    const out = await runCli(['make:model', 'brand', '--table', '--fields', 'name:text!,country:select(de|fr),category:belongsTo(category),tags:manyToMany(tag)'], { baseDir: site, dbPath });
    expect(out).toContain("Created model 'brand'");
    await expect(runCli(['make:model', 'bad"name', '--table'], { baseDir: site, dbPath })).rejects.toThrow();
    // The post-type path still works without --table.
    expect(await runCli(['make:model', 'event', '--fields', 'when:date'], { baseDir: site, dbPath })).toContain("Created model 'event'");

    expect((await send('POST', '/api/v1/models/brand', { name: 'Acme', country: 'de' })).status).toBe(201);
    const types = await runCli(['generate:types'], { baseDir: site, dbPath });
    expect(types).toContain('models at');
    const dts = readFileSync(join(site, 'models', 'mayo-models.d.ts'), 'utf8');
    expect(dts).toContain('export interface Brand {');
    expect(dts).toContain('  country: "de" | "fr" | null;');
    expect(dts).toContain('  tags: string[];');
    expect(dts).toContain('  brand: Brand;');
  });

  it('pages the model change history and reports meta.pagination', async () => {
    expect(
      (await send('POST', '/api/v1/schema/models', { slug: 'paged', label: 'Paged', fields: [{ name: 'name', label: 'Name', type: 'text' }] })).status
    ).toBe(201);
    const def = (await send('GET', '/api/v1/schema/models/paged')).json.data;
    const updated = await send('PUT', '/api/v1/schema/models/paged', {
      ...def,
      fields: [...def.fields, { name: 'extra', label: 'Extra', type: 'text' }],
    });
    expect(updated.status, JSON.stringify(updated.json)).toBe(200);
    const first = await send('GET', '/api/v1/schema/models/paged/changes?limit=1&page=1');
    expect(first.json.data.items).toHaveLength(1);
    expect(first.json.meta.pagination).toEqual({ total: 2, page: 1, limit: 1, totalPages: 2 });
    const second = await send('GET', '/api/v1/schema/models/paged/changes?limit=1&page=2');
    expect(second.json.data.items).toHaveLength(1);
    expect(second.json.data.items[0].id).not.toBe(first.json.data.items[0].id);
    const all = await send('GET', '/api/v1/schema/models/paged/changes');
    expect(all.json.data.items).toHaveLength(2);
    expect(all.json.meta.pagination).toMatchObject({ total: 2, page: 1, limit: 100, totalPages: 1 });
  });

  // MySQL cannot roll back DDL, so a value too long for the VARCHAR(255) key column is
  // refused before any statement runs, for unique and for a plain index alike.
  it.skipIf(!onMysql)('MySQL: making a long-valued field unique or indexed is refused before any DDL', async () => {
    expect((await send('POST', '/api/v1/schema/models', { slug: 'note', label: 'Note', fields: [{ name: 'body', label: 'Body', type: 'text' }] })).status).toBe(201);
    expect((await send('POST', '/api/v1/models/note', { body: 'x'.repeat(300) })).status).toBe(201);
    const def = (await send('GET', '/api/v1/schema/models/note')).json.data;
    for (const flag of [{ unique: true }, { index: true }]) {
      const res = await send('PUT', '/api/v1/schema/models/note', {
        ...def,
        fields: [{ ...def.fields[0], ...flag }, { name: 'extra', label: 'Extra', type: 'text' }],
      });
      expect(res.status, JSON.stringify(res.json)).toBe(409);
      expect(res.json.error!.code).toBe('SCHEMA_CHANGE_FAILED');
      expect(res.json.error!.message).toMatch(/longer than 255 characters.*nothing was changed/);
    }
    const after = (await send('GET', '/api/v1/schema/models/note')).json.data;
    expect(after.fields.map((f: { name: string }) => f.name)).toEqual(['body']);
    expect((await send('GET', '/api/v1/models/note')).json.data.pagination.total).toBe(1);
    // And a new over-long value for an indexed field is a 400 field error, never truncated.
    expect((await send('POST', '/api/v1/schema/models', { slug: 'tagged', label: 'Tagged', fields: [{ name: 'sku', label: 'SKU', type: 'text', index: true }] })).status).toBe(201);
    expect((await send('POST', '/api/v1/models/tagged', { sku: 'y'.repeat(256) })).status).toBe(422);
    expect((await send('POST', '/api/v1/models/tagged', { sku: 'y'.repeat(255) })).status).toBe(201);
  });
});
