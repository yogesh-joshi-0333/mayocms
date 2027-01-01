import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Tasks 140/141/150/151/152 slice: model list filter operators and caps, sparse
// fieldsets, ETag/If-Match, batch writes, date + multiselect fields, field
// defaults/help and non-unique indexes. No core migration: model definitions
// are JSON and model tables are runtime DDL.
describe('model API hardening (filters, ETag, batch, new field kinds)', () => {
  let site: string;
  let server: Server;
  let base = '';
  let admin = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const ids: Record<string, string> = {};

  const send = async (method: string, path: string, body?: unknown, cookie = admin, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses
    let json: any = {};
    try { json = JSON.parse(text); } catch { /* 304 has no body */ }
    return { status: res.status, json, etag: res.headers.get('etag'), link: res.headers.get('link') };
  };
  const names = async (path: string) => {
    const r = await send('GET', path);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return r.json.data.items.map((i: any) => i.name).sort();
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-model-api-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!', databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' } }, '');
    const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'admin@example.com', password: 'SuperSecret123!' }) });
    admin = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(admin).toBeTruthy();

    const made = await send('POST', '/api/v1/schema/models', {
      slug: 'gadget', label: 'Gadgets', publicRead: true,
      fields: [
        { name: 'name', label: 'Name', type: 'text', required: true },
        { name: 'price', label: 'Price', type: 'number' },
        { name: 'note', label: 'Note', type: 'text' },
        { name: 'released', label: 'Released', type: 'date' },
        { name: 'colours', label: 'Colours', type: 'multiselect', options: ['red', 'green', 'blue'] },
        { name: 'state', label: 'State', type: 'text', default: 'new', help: 'Where the gadget is in its life.' },
        { name: 'sku', label: 'SKU', type: 'text', index: true },
      ],
    });
    expect(made.status, JSON.stringify(made.json)).toBeLessThan(300);

    for (const row of [
      { name: 'alpha', price: 10, note: 'first', released: '2026-01-15', colours: ['red', 'red', 'blue'], sku: 'A1' },
      { name: 'beta', price: 20, released: '2026-06-01', colours: ['green'], state: 'used', sku: 'B1' },
      { name: '100% cotton', price: 30, note: 'pct', sku: 'A1' },
      { name: '1000 cotton', price: 40, note: 'plain', sku: 'C1' },
    ]) {
      const r = await send('POST', '/api/v1/models/gadget', row);
      expect(r.status, JSON.stringify(r.json)).toBe(201);
      ids[row.name] = r.json.data.id;
    }
  }, 120_000);

  afterAll(async () => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('date and multiselect fields validate, dedupe and round-trip; defaults and help stick', async () => {
    const alpha = await send('GET', `/api/v1/models/gadget/${ids.alpha}`);
    expect(alpha.json.data.released).toBe('2026-01-15');
    expect(alpha.json.data.colours).toEqual(['red', 'blue']);
    expect(alpha.json.data.state).toBe('new'); // default applied when omitted
    const beta = await send('GET', `/api/v1/models/gadget/${ids.beta}`);
    expect(beta.json.data.state).toBe('used'); // explicit value wins
    expect((await send('POST', '/api/v1/models/gadget', { name: 'bad-date', released: '2026-02-30' })).status).toBe(422);
    expect((await send('POST', '/api/v1/models/gadget', { name: 'bad-date2', released: '15/01/2026' })).status).toBe(422);
    expect((await send('POST', '/api/v1/models/gadget', { name: 'bad-colour', colours: ['purple'] })).status).toBe(422);
    const models = await send('GET', '/api/v1/models');
    const gadget = models.json.data.items.find((m: { slug: string }) => m.slug === 'gadget');
    expect(gadget.fields.find((f: { name: string }) => f.name === 'state').help).toContain('life');
    // A default that is not a valid value is refused when the model is defined.
    const bad = await send('POST', '/api/v1/schema/models', {
      slug: 'baddef', label: 'Bad', fields: [{ name: 'kind', label: 'Kind', type: 'select', options: ['a', 'b'], default: 'zzz' }],
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
  });

  it('a non-unique index is created for an indexed field and duplicates still fit', async () => {
    const conn = getDatabase();
    const sql = sqlFor(conn);
    // Read the index list from each engine's own catalog; `unique` is true for a UNIQUE index.
    let rows: Array<{ name: string; unique: boolean }>;
    if (conn.dialect === 'postgres') {
      rows = (await sql.all("SELECT indexname AS name, indexdef AS def FROM pg_indexes WHERE tablename = 'm_gadget'"))
        .map((r) => ({ name: String(r.name), unique: /UNIQUE/i.test(String(r.def ?? '')) }));
    } else if (conn.dialect === 'mysql') {
      rows = (await sql.all("SELECT INDEX_NAME AS name, NON_UNIQUE AS non_unique FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'm_gadget'"))
        .map((r) => ({ name: String(r.name), unique: Number(r.non_unique) === 0 }));
    } else {
      rows = (await sql.all("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'm_gadget'"))
        .map((r) => ({ name: String(r.name), unique: /UNIQUE/i.test(String(r.sql ?? '')) }));
    }
    const ix = rows.find((r) => r.name.includes('sku'));
    expect(ix, JSON.stringify(rows)).toBeTruthy();
    expect(ix!.unique, JSON.stringify(rows)).toBe(false);
    expect(await names('/api/v1/models/gadget?sku=A1')).toEqual(['100% cotton', 'alpha']);
    // Shared list contract (task 140): meta.pagination mirrors data.pagination.
    const list = await send('GET', '/api/v1/models/gadget?limit=2&page=1');
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination).toEqual(list.json.data.pagination);
    expect(list.json.meta.pagination).toMatchObject({ page: 1, limit: 2 });
  });

  it('filter operators in, nin, null, between and contains work and validate', async () => {
    expect(await names('/api/v1/models/gadget?price.in=10,30')).toEqual(['100% cotton', 'alpha']);
    expect(await names('/api/v1/models/gadget?price.nin=10,30')).toEqual(['1000 cotton', 'beta']);
    expect(await names('/api/v1/models/gadget?note.null=true')).toEqual(['beta']);
    expect(await names('/api/v1/models/gadget?note.null=false')).toEqual(['100% cotton', '1000 cotton', 'alpha']);
    expect(await names('/api/v1/models/gadget?price.between=15,35')).toEqual(['100% cotton', 'beta']);
    expect(await names('/api/v1/models/gadget?released.between=2026-01-01,2026-03-01')).toEqual(['alpha']);
    expect(await names('/api/v1/models/gadget?name.contains=cotton')).toEqual(['100% cotton', '1000 cotton']);
    // LIKE wildcards in the value are literal, for contains and like alike.
    expect(await names('/api/v1/models/gadget?name.contains=100%25')).toEqual(['100% cotton']);
    expect(await names('/api/v1/models/gadget?name.like=100%25')).toEqual(['100% cotton']);
    expect((await send('GET', '/api/v1/models/gadget?note.null=maybe')).status).toBe(400);
    expect((await send('GET', '/api/v1/models/gadget?price.between=35,15')).status).toBe(400);
    expect((await send('GET', '/api/v1/models/gadget?price.between=15')).status).toBe(400);
    expect((await send('GET', `/api/v1/models/gadget?price.in=${Array.from({ length: 101 }, (_, i) => i).join(',')}`)).status).toBe(400);
    expect((await send('GET', '/api/v1/models/gadget?price.in=10,abc')).status).toBe(400);
  });

  it('more than ten filters is refused, and injection-shaped input stays a value', async () => {
    const many = Array.from({ length: 11 }, (_, i) => `price.gt=${i}`).join('&');
    // Repeated keys collapse in the query parser, so use distinct operators/fields too.
    const distinct = 'name=a&price=1&note=b&sku=c&state=d&released=2026-01-01&price.gt=0&price.lt=99&name.ne=x&sku.ne=y&state.ne=z';
    expect((await send('GET', `/api/v1/models/gadget?${distinct}`)).status).toBe(400);
    expect((await send('GET', `/api/v1/models/gadget?${many}`)).status).toBe(200); // one surviving key
    expect(await names(`/api/v1/models/gadget?name=${encodeURIComponent("' OR 1=1 --")}`)).toEqual([]);
    expect((await send('GET', `/api/v1/models/gadget?sort=${encodeURIComponent('name; DROP TABLE m_gadget')}`)).status).toBe(400);
    expect((await send('GET', `/api/v1/models/gadget?${encodeURIComponent('name;DROP')}=x`)).status).toBe(400);
  });

  it('fields= returns a sparse fieldset on list and single reads', async () => {
    const list = await send('GET', '/api/v1/models/gadget?fields=name,price&sort=name');
    expect(list.status).toBe(200);
    for (const item of list.json.data.items) expect(Object.keys(item).sort()).toEqual(['id', 'name', 'price']);
    const one = await send('GET', `/api/v1/models/gadget/${ids.alpha}?fields=name`);
    expect(Object.keys(one.json.data).sort()).toEqual(['id', 'name']);
    expect((await send('GET', '/api/v1/models/gadget?fields=name,nope')).status).toBe(400);
    expect((await send('GET', `/api/v1/models/gadget/${ids.alpha}?fields=${encodeURIComponent('name;DROP')}`)).status).toBe(400);
  });

  it('paged lists carry Link headers keeping the query (task 140)', async () => {
    const page1 = await send('GET', '/api/v1/models/gadget?limit=2&page=1&sort=name');
    expect(page1.status).toBe(200);
    expect(page1.link).toContain('</api/v1/models/gadget?limit=2&page=2&sort=name>; rel="next"');
    expect(page1.link).toContain('rel="last"');
    expect(page1.link).not.toContain('rel="prev"');
    const page2 = await send('GET', '/api/v1/models/gadget?limit=2&page=2&sort=name');
    expect(page2.link).toContain('rel="prev"');
    expect(page2.link).not.toContain('rel="next"');
  });

  it('ETag/If-None-Match answer 304 and If-Match guards update and delete with 412', async () => {
    const one = await send('GET', `/api/v1/models/gadget/${ids.alpha}`);
    expect(one.etag).toBeTruthy();
    expect((await send('GET', `/api/v1/models/gadget/${ids.alpha}`, undefined, admin, { 'If-None-Match': one.etag! })).status).toBe(304);
    const stale = await send('PATCH', `/api/v1/models/gadget/${ids.alpha}`, { price: 11 }, admin, { 'If-Match': '"stale"' });
    expect(stale.status).toBe(412);
    expect((await send('GET', `/api/v1/models/gadget/${ids.alpha}`)).json.data.price).toBe(10);
    const ok = await send('PATCH', `/api/v1/models/gadget/${ids.alpha}`, { price: 11 }, admin, { 'If-Match': one.etag! });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.etag).toBeTruthy();
    expect(ok.etag).not.toBe(one.etag);
    expect((await send('DELETE', `/api/v1/models/gadget/${ids.alpha}`, undefined, admin, { 'If-Match': one.etag! })).status).toBe(412);
    const list = await send('GET', '/api/v1/models/gadget');
    expect(list.etag).toBeTruthy();
    expect((await send('GET', '/api/v1/models/gadget', undefined, admin, { 'If-None-Match': list.etag! })).status).toBe(304);
  });

  it('an ETag from a fields= or include=related read passes If-Match', async () => {
    const projected = await send('GET', `/api/v1/models/gadget/${ids.beta}?fields=name`);
    expect(projected.etag).toBeTruthy();
    const patched = await send('PATCH', `/api/v1/models/gadget/${ids.beta}`, { note: 'via projected etag' }, admin, { 'If-Match': projected.etag! });
    expect(patched.status, JSON.stringify(patched.json)).toBe(200);
    const related = await send('GET', `/api/v1/models/gadget/${ids.beta}?include=related`);
    expect(related.etag).toBeTruthy();
    expect(related.json.data._related).toBeDefined();
    const patched2 = await send('PATCH', `/api/v1/models/gadget/${ids.beta}`, { note: 'via related etag' }, admin, { 'If-Match': related.etag! });
    expect(patched2.status, JSON.stringify(patched2.json)).toBe(200);
    // The projected/related ETag is the full-record ETag, so If-None-Match still works on a plain read.
    const plain = await send('GET', `/api/v1/models/gadget/${ids.beta}`);
    expect(plain.etag).toBe(patched2.etag);
  });

  it('include is capped at one level: deeper or unknown includes are a 422 with details (task 151)', async () => {
    const deep = await send('GET', `/api/v1/models/gadget/${ids.beta}?include=related.related`);
    expect(deep.status).toBe(422);
    expect(deep.json.error.details).toBeTruthy();
    expect((await send('GET', `/api/v1/models/gadget/${ids.beta}?include=bogus`)).status).toBe(422);
    expect((await send('GET', `/api/v1/models/gadget/${ids.beta}?include=related`)).status).toBe(200);
    expect((await send('GET', `/api/v1/models/gadget/${ids.beta}`)).status).toBe(200);
  });

  it('injection-shaped filter, search and sort values stay values (task 151 fuzz shapes)', async () => {
    for (const shape of ["' OR '1'='1", "'; DELETE FROM m_gadget; --", "' UNION SELECT * FROM users --", '\\"; DROP TABLE users; --', '%_']) {
      expect(await names(`/api/v1/models/gadget?name=${encodeURIComponent(shape)}`), shape).toEqual([]);
      expect((await send('GET', `/api/v1/models/gadget?search=${encodeURIComponent(shape)}`)).status, shape).toBe(200);
    }
    // The table and its rows survive every shape above.
    expect((await names('/api/v1/models/gadget')).length).toBeGreaterThanOrEqual(3);
    expect((await send('GET', `/api/v1/models/gadget?sort=${encodeURIComponent('(CASE WHEN 1=1 THEN name END)')}`)).status).toBe(400);
  });

  it('settings and single-post reads send ETags and answer 304 (task 141)', async () => {
    const settings = await send('GET', '/api/v1/settings');
    expect(settings.status).toBe(200);
    expect(settings.etag).toBeTruthy();
    expect((await send('GET', '/api/v1/settings', undefined, admin, { 'If-None-Match': settings.etag! })).status).toBe(304);
    const made = await send('POST', '/api/v1/content/post', { title: 'ETag post', status: 'published', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] });
    expect(made.status, JSON.stringify(made.json)).toBeLessThan(300);
    const postId = made.json.data.post?.id ?? made.json.data.id;
    expect(postId).toBeTruthy();
    const post = await send('GET', `/api/v1/content/post/${postId}`);
    expect(post.status, JSON.stringify(post.json)).toBe(200);
    expect(post.etag).toBeTruthy();
    expect((await send('GET', `/api/v1/content/post/${postId}`, undefined, admin, { 'If-None-Match': post.etag! })).status).toBe(304);
    expect((await send('GET', `/api/v1/content/post/${postId}`, undefined, admin, { 'If-None-Match': '"stale"' })).status).toBe(200);
  });

  it('batch writes report per-item results, cap at 100 and check permission per operation', async () => {
    const r = await send('POST', '/api/v1/models/gadget/batch', {
      operations: [
        { op: 'create', data: { name: 'gamma', price: 5 } },
        { op: 'update', id: ids.beta, data: { price: 21 } },
        { op: 'create', data: { price: 1 } },
        { op: 'delete', id: 'missing-id' },
        { op: 'bogus' },
      ],
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const results = r.json.data.results;
    expect(results.map((x: { ok: boolean }) => x.ok)).toEqual([true, true, false, false, false]);
    expect(results[0].data.state).toBe('new');
    expect((await send('GET', `/api/v1/models/gadget/${ids.beta}`)).json.data.price).toBe(21);
    const gammaId = results[0].data.id;
    const del = await send('POST', '/api/v1/models/gadget/batch', { operations: [{ op: 'delete', id: gammaId }] });
    expect(del.json.data.results[0].ok).toBe(true);
    expect((await send('POST', '/api/v1/models/gadget/batch', { operations: [] })).status).toBe(400);
    expect((await send('POST', '/api/v1/models/gadget/batch', { operations: Array.from({ length: 101 }, () => ({ op: 'delete', id: 'x' })) })).status).toBe(400);
    // Anonymous callers may read this public model but may not write through batch.
    const anon = await send('POST', '/api/v1/models/gadget/batch', { operations: [{ op: 'create', data: { name: 'anon-made' } }] }, '');
    expect(anon.json.data.results[0].ok).toBe(false);
    expect(await names('/api/v1/models/gadget?name=anon-made')).toEqual([]);
  });
});
