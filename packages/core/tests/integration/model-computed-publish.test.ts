import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getModelRecord, getModelRecords } from '../../src/server/theme-api.js';
import { rawQuery, testDialect } from '../helpers/dialect.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses in assertions
type Json = { success: boolean; data?: any; error?: { code: string; message: string; details?: any } };

// F12: computed fields and the publish permission, on every surface that reads or writes records.
describe(`F12 computed fields and publishing (${testDialect})`, () => {
  let site: string;
  let server: Server;
  let baseUrl = '';
  let admin = '';
  let writer = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, mysqlFlag: process.env.MAYO_EXPERIMENTAL_MYSQL };

  const send = async (method: string, path: string, body?: unknown, cookie = admin) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as Json };
  };
  const page = async (path: string, cookie = '') => {
    const res = await fetch(`${baseUrl}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
    return { status: res.status, text: await res.text() };
  };
  const login = async (user: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: user, password }),
    });
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const start = async () => {
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-f12-'));
    process.env.MAYO_SITE_DIR = site;
    if (testDialect === 'mysql') process.env.MAYO_EXPERIMENTAL_MYSQL = '1';
    if (testDialect === 'sqlite') process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    // A controller reading models through ctx.models, and a code-owned model with a computed field.
    mkdirSync(join(site, 'controllers'), { recursive: true });
    mkdirSync(join(site, 'models'), { recursive: true });
    writeFileSync(join(site, 'routes.ts'), `export default [{ method: 'GET', path: '/catalog/:model', controller: 'CatalogController.index' }];\n`);
    writeFileSync(join(site, 'controllers', 'CatalogController.mjs'), `export default { async index(ctx) { return { items: await ctx.models.list(ctx.params.model, { sort: 'created_at' }) }; } };\n`);
    writeFileSync(
      join(site, 'models', 'coupon.mjs'),
      `export default { slug: 'coupon', label: 'Coupons', publicRead: true, fields: [
        { name: 'code', label: 'Code', type: 'text' },
        { name: 'percent', label: 'Percent', type: 'number' },
        { name: 'shout', label: 'Shout', type: 'computed', expression: "concat(upper(code), ' -', percent, '%')" },
      ] };\n`
    );
    await start();
    const install = await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'F12',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: testDialect,
        ...(testDialect !== 'sqlite' ? { databaseUrl: process.env.DATABASE_URL } : {}),
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      ''
    );
    expect(install.status, JSON.stringify(install.json)).toBe(200);
    // Restart so the models/ folder is synced into the installed database (as on a real start).
    server.close();
    closeDatabase();
    await start();
    admin = await login('admin', 'SuperSecret123!');
    expect(admin).not.toBe('');
  });

  afterAll(async () => {
    server?.close();
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    if (prev.mysqlFlag === undefined) delete process.env.MAYO_EXPERIMENTAL_MYSQL;
    else process.env.MAYO_EXPERIMENTAL_MYSQL = prev.mysqlFlag;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('validates computed expressions when a model is saved', async () => {
    const bad = [
      [{ name: 'a', label: 'A', type: 'computed', expression: 'nope * 2' }, /Unknown field "nope"/],
      [{ name: 'a', label: 'A', type: 'computed', expression: 'a + 1' }, /cycle/],
      [{ name: 'a', label: 'A', type: 'computed', expression: "upper(1) + 'x'" }, /upper\(\) needs string/],
      [{ name: 'a', label: 'A', type: 'computed', expression: "process.mainModule.require('child_process')" }, /Unexpected character "\."/],
      [{ name: 'a', label: 'A', type: 'computed', expression: 'x'.repeat(501) }, /at most 500/],
    ] as const;
    for (const [field, message] of bad) {
      const res = await send('POST', '/api/v1/schema/models', { slug: 'bad', label: 'Bad', fields: [{ name: 'x', label: 'X', type: 'number' }, field] });
      expect(res.status, JSON.stringify(res.json)).toBe(400);
      expect(res.json.error!.message).toMatch(message);
    }
    expect((await send('GET', '/api/v1/schema/models')).json.data.items.map((m: { slug: string }) => m.slug)).toEqual(['coupon']);
  });

  it('computes values on every read surface and refuses writing, sorting and filtering them', async () => {
    const created = await send('POST', '/api/v1/schema/models', {
      slug: 'item',
      label: 'Item',
      publicRead: true,
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true },
        { name: 'slug', label: 'Slug', type: 'slug' },
        { name: 'price', label: 'Price', type: 'decimal' },
        { name: 'qty', label: 'Qty', type: 'number' },
        { name: 'total', label: 'Total', type: 'computed', expression: 'round(price * qty, 2)' },
        { name: 'title', label: 'Title', type: 'computed', expression: "concat(upper(name), ' (', coalesce(total, 0), ')')" },
      ],
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    // No column for computed fields.
    expect((await send('GET', '/api/v1/schema/models/item/changes')).json.data.items[0].statements).not.toMatch(/total|title/);

    const rec = await send('POST', '/api/v1/models/item', { name: 'mug', slug: 'mug', price: '2.50', qty: 3 });
    expect(rec.status, JSON.stringify(rec.json)).toBe(201);
    expect(rec.json.data).toMatchObject({ total: 7.5, title: 'MUG (7.5)' });
    const id = rec.json.data.id as string;

    // Writes of computed fields are refused with a clear message.
    const write = await send('POST', '/api/v1/models/item', { name: 'x', total: 1 });
    expect(write.status).toBe(400);
    expect(write.json.error!.details).toEqual([{ path: 'total', message: '"total" is a computed field and cannot be set.' }]);
    expect((await send('PATCH', `/api/v1/models/item/${id}`, { title: 'hacked' })).status).toBe(400);
    const patched = await send('PATCH', `/api/v1/models/item/${id}`, { qty: 4 });
    expect(patched.json.data).toMatchObject({ total: 10, title: 'MUG (10)' });

    // Sort and filter on computed fields: refused.
    expect((await send('GET', '/api/v1/models/item?sort=-total')).json.error!.message).toMatch(/computed field/);
    expect((await send('GET', '/api/v1/models/item?total.gt=1')).json.error!.message).toMatch(/computed and cannot be filtered/);

    // REST (single + list), WP endpoints, theme API, ctx.models, no-code route.
    expect((await send('GET', `/api/v1/models/item/${id}`, undefined, '')).json.data.total).toBe(10);
    expect((await send('GET', '/api/v1/models/item', undefined, '')).json.data.items[0].title).toBe('MUG (10)');
    const wp = await send('GET', '/wp-json/wp/v2/item', undefined, '');
    expect(JSON.stringify(wp.json)).toContain('"total":10');
    expect(JSON.stringify((await send('GET', `/wp-json/wp/v2/item/${id}`, undefined, '')).json)).toContain('"title":"MUG (10)"');
    expect((await getModelRecords('item'))[0]!.total).toBe(10);
    expect((await getModelRecord('item', 'mug'))!.title).toBe('MUG (10)');
    expect((await send('GET', '/catalog/item', undefined, '')).json.items[0].total).toBe(10);
    expect((await send('POST', '/api/v1/routes', { method: 'GET', path: '/items/:slug', action: 'show', model: 'item', rules: { memberFields: ['price'] } })).status).toBe(201);
    expect((await send('POST', '/api/v1/routes', { method: 'GET', path: '/items-sorted', action: 'list', model: 'item', sort: 'total' })).status).toBe(400);
    const shown = await page('/items/mug');
    expect(shown.status).toBe(200);
    // total and title read the members-only price, so visitors do not see them either.
    expect(shown.text).not.toContain('MUG (10)');
    expect(shown.text).not.toMatch(/<dd>10<\/dd>/);
    expect((await page('/items/mug', admin)).text).toContain('MUG (10)');

    // Code-owned model from models/coupon.mjs (defineModel shape) has its computed field too.
    expect((await send('POST', '/api/v1/models/coupon', { code: 'save', percent: 10 })).json.data.shout).toBe('SAVE -10%');
  });

  it('adds a publish permission and only shows published records to readers without update', async () => {
    const created = await send('POST', '/api/v1/schema/models', {
      slug: 'article',
      label: 'Article',
      publicRead: true,
      publishable: true,
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true },
        { name: 'slug', label: 'Slug', type: 'slug' },
        { name: 'shout', label: 'Shout', type: 'computed', expression: "concat(upper(title), ' [', status, ']')" },
      ],
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    expect((await send('POST', '/api/v1/schema/models', { slug: 'clash', label: 'C', publishable: true, fields: [{ name: 'status', label: 'S', type: 'text' }] })).status).toBe(400);

    const roles = (await send('GET', '/api/v1/users/roles')).json.data;
    expect(roles.availablePermissions.map((p: { id: string }) => p.id)).toContain('model:article:publish');
    for (const role of ['admin', 'editor']) expect(roles.items.find((r: { id: string }) => r.id === role).permissions).toContain('model:article:publish');
    expect(roles.items.find((r: { id: string }) => r.id === 'author').permissions).not.toContain('model:article:publish');

    // Status defaults to draft; admin may publish.
    const draft = await send('POST', '/api/v1/models/article', { title: 'Draft one', slug: 'draft-one' });
    expect(draft.json.data).toMatchObject({ status: 'draft', shout: 'DRAFT ONE [draft]' });
    const live = await send('POST', '/api/v1/models/article', { title: 'Live one', slug: 'live-one', status: 'published' });
    expect(live.status, JSON.stringify(live.json)).toBe(201);
    expect(live.json.data.status).toBe('published');
    expect((await send('POST', '/api/v1/models/article', { title: 'Bad', status: 'archived' })).status).toBe(400);

    // A writer with read/create/update but no publish.
    const role = await send('POST', '/api/v1/users/roles', { name: 'Writer', permissions: ['model:article:read', 'model:article:create', 'model:article:update'] });
    expect(role.status, JSON.stringify(role.json)).toBe(201);
    expect((await send('POST', '/api/v1/users', { username: 'writer', email: 'writer@example.com', displayName: 'W', password: 'UserSecret123!', roleId: role.json.data.id })).status).toBe(201);
    writer = await login('writer', 'UserSecret123!');
    const models = (await send('GET', '/api/v1/models', undefined, writer)).json.data.items;
    expect(models.find((m: { slug: string }) => m.slug === 'article').can).toEqual({ create: true, update: true, delete: false, publish: false });
    expect((await send('POST', '/api/v1/models/article', { title: 'Sneaky', status: 'published' }, writer)).status).toBe(403);
    const mine = await send('POST', '/api/v1/models/article', { title: 'Mine', status: 'draft' }, writer);
    expect(mine.status).toBe(201);
    expect((await send('PATCH', `/api/v1/models/article/${mine.json.data.id}`, { status: 'published' }, writer)).status).toBe(403);
    expect((await send('PATCH', `/api/v1/models/article/${live.json.data.id}`, { status: 'draft' }, writer)).status).toBe(403);
    // Editing other fields of a published record keeps working; sending the unchanged status too.
    expect((await send('PATCH', `/api/v1/models/article/${live.json.data.id}`, { title: 'Live one', status: 'published' }, writer)).status).toBe(200);
    // Writers (update permission) see drafts.
    expect((await send('GET', '/api/v1/models/article', undefined, writer)).json.data.pagination.total).toBe(3);

    // Anonymous readers: published only, on every surface.
    const anonList = await send('GET', '/api/v1/models/article', undefined, '');
    expect(anonList.json.data.items.map((r: { slug: string }) => r.slug)).toEqual(['live-one']);
    expect(anonList.json.data.pagination.total).toBe(1);
    expect((await send('GET', `/api/v1/models/article/${draft.json.data.id}`, undefined, '')).status).toBe(404);
    expect((await send('GET', '/api/v1/models/article/draft-one', undefined, '')).status).toBe(404);
    expect((await send('GET', '/api/v1/models/article?status=draft', undefined, '')).json.data.items).toEqual([]);
    const wp = await send('GET', '/wp-json/wp/v2/article', undefined, '');
    expect(wp.headers.get('x-wp-total')).toBe('1');
    expect((await send('GET', `/wp-json/wp/v2/article/${draft.json.data.id}`, undefined, '')).status).toBe(404);
    expect((await getModelRecords('article')).map((r) => r.slug)).toEqual(['live-one']);
    expect(await getModelRecord('article', 'draft-one')).toBeNull();
    expect((await send('GET', '/catalog/article', undefined, '')).json.items.map((r: { slug: string }) => r.slug)).toEqual(['live-one']);
    expect((await send('POST', '/api/v1/routes', { method: 'GET', path: '/articles', action: 'list', model: 'article' })).status).toBe(201);
    expect((await send('POST', '/api/v1/routes', { method: 'GET', path: '/articles/:slug', action: 'show', model: 'article' })).status).toBe(201);
    const list = await page('/articles');
    expect(list.text).toContain('Live one');
    expect(list.text).not.toContain('Draft one');
    expect((await page('/articles/draft-one')).status).toBe(404);
    expect((await page('/articles/live-one')).status).toBe(200);

    // Admin (update) sees everything on the same surfaces.
    expect((await send('GET', '/api/v1/models/article', undefined, admin)).json.data.pagination.total).toBe(3);
    expect((await send('GET', '/api/v1/models/article?status=draft&sort=status', undefined, admin)).json.data.pagination.total).toBe(2);
    expect((await page('/articles', admin)).text).toContain('Draft one');

    // Turning publishing off drops the column (confirmation needed); on again: existing records stay visible.
    // (shout reads status, so it must go too.)
    expect((await send('PUT', '/api/v1/schema/models/article', { ...created.json.data, publishable: false })).json.error!.message).toMatch(/Unknown field "status"/);
    const off = await send('PUT', '/api/v1/schema/models/article', { ...created.json.data, publishable: false, fields: created.json.data.fields.slice(0, 2) });
    expect(off.status).toBe(409);
    expect((await send('PUT', '/api/v1/schema/models/article', { ...created.json.data, publishable: false, fields: created.json.data.fields.slice(0, 2), confirm: true })).status).toBe(200);
    expect((await send('GET', '/api/v1/models/article', undefined, '')).json.data.pagination.total).toBe(3);
    expect((await send('PUT', '/api/v1/schema/models/article', { ...created.json.data, fields: created.json.data.fields.slice(0, 2), publishable: true })).status).toBe(200);
    expect((await send('GET', '/api/v1/models/article', undefined, '')).json.data.pagination.total).toBe(3);

    // Non-publishable models behave as before: no status, writers create freely.
    const item = (await send('GET', '/api/v1/models/item', undefined, '')).json.data.items[0];
    expect(item).not.toHaveProperty('status');
  });

  it('gives models created before the publish permission existed that permission on the next start', async () => {
    await rawQuery('DELETE FROM role_permissions WHERE permission_id = ?', ['model:item:publish']);
    await rawQuery('DELETE FROM permissions WHERE id = ?', ['model:item:publish']);
    server.close();
    closeDatabase();
    await start();
    admin = await login('admin', 'SuperSecret123!');
    const roles = (await send('GET', '/api/v1/users/roles')).json.data;
    expect(roles.availablePermissions.map((p: { id: string }) => p.id)).toContain('model:item:publish');
    expect(roles.items.find((r: { id: string }) => r.id === 'editor').permissions).toContain('model:item:publish');
  });
});
