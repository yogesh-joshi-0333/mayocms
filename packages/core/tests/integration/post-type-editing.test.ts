import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('feedback #3: post type and field editing', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-cpt-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Types',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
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

  it('edits post types and fields, reorders fields, and reports item counts', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose test helper
    type Loose = any;
    const json = async (r: Response) => (await r.json()) as { data: Record<string, Loose> };
    const type = (await json(await send('POST', '/api/v1/schema/post-types', { slug: 'products', singularName: 'Product', pluralName: 'Products' }))).data.postType;
    const add = async (body: unknown) => (await json(await send('POST', `/api/v1/schema/post-types/${type.id}/fields`, body))).data.field;
    const price = await add({ fieldKey: 'price', fieldLabel: 'Price', fieldType: 'number' });
    const size = await add({ fieldKey: 'size', fieldLabel: 'Size', fieldType: 'select', options: ['s', 'm'] });
    const specs = await add({ fieldKey: 'specs', fieldLabel: 'Specs', fieldType: 'repeater', options: ['label', 'value'] });
    expect(specs.optionsJson).toBe('["label","value"]'); // repeater keeps its column names

    // Post type settings change; slug is not editable.
    expect((await send('PATCH', `/api/v1/schema/post-types/${type.id}`, { slug: 'other' })).status).toBe(400);
    const patched = await send('PATCH', `/api/v1/schema/post-types/${type.id}`, { pluralName: 'Shop Items', hasArchive: false });
    expect(patched.status).toBe(200);
    expect((await json(patched)).data.postType).toMatchObject({ slug: 'products', pluralName: 'Shop Items', hasArchive: false });

    // Field label/required/options change; key and type are not editable.
    expect((await send('PATCH', `/api/v1/schema/fields/${size.id}`, { fieldKey: 'x' })).status).toBe(400);
    expect((await send('PATCH', `/api/v1/schema/fields/${size.id}`, { fieldLabel: 'Shirt size', isRequired: true, options: ['s', 'm', 'l'] })).status).toBe(200);

    // Reorder must name every field exactly once.
    expect((await send('PUT', `/api/v1/schema/post-types/${type.id}/field-order`, { fieldIds: [price.id] })).status).toBe(400);
    expect((await send('PUT', `/api/v1/schema/post-types/${type.id}/field-order`, { fieldIds: [specs.id, size.id, price.id] })).status).toBe(200);

    // New options are enforced by the content API; required now applies.
    expect((await send('POST', '/api/v1/content/products', { title: 'Tee', slug: 'tee', status: 'published', customFields: { price: 5 } })).status).toBe(400);
    expect(
      (await send('POST', '/api/v1/content/products', { title: 'Tee', slug: 'tee', status: 'published', customFields: { price: 5, size: 'l', specs: [{ label: 'Cotton', value: '100%' }] } })).status
    ).toBe(201);

    const list = (await json(await fetch(`${baseUrl}/api/v1/schema/post-types`, { headers: { Cookie: cookie } }))).data.items as Array<Loose>;
    const products = list.find((t) => t.slug === 'products');
    expect(products.fields.map((f: { fieldKey: string }) => f.fieldKey)).toEqual(['specs', 'size', 'price']);
    expect(products.fields[1]).toMatchObject({ fieldLabel: 'Shirt size', isRequired: true, optionsJson: '["s","m","l"]' });
    expect(products.postCount).toBe(1);
  });
});
