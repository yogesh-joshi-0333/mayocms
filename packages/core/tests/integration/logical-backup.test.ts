import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, createDatabase, getDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getBackupsDir } from '../../src/server/services/db/backup-service.js';
import { createLogicalBackup, restoreLogicalBackup } from '../../src/server/services/db/logical-backup.js';
import { listRecords } from '../../src/server/services/schema/model-service.js';
import { onSqlite, testDialect } from '../helpers/dialect.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses in assertions
type Json = { success: boolean; data?: any; error?: { code: string; message: string; details?: any } };

// F12: full logical backups (*.json.gz). Created through the API on PostgreSQL/MySQL and directly on
// SQLite (whose API backups are file copies), restored through the API on every engine.
describe(`logical backup and restore (${testDialect})`, () => {
  let site: string;
  let server: Server;
  let baseUrl = '';
  let admin = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, mysqlFlag: process.env.MAYO_EXPERIMENTAL_MYSQL };

  const send = async (method: string, path: string, body?: unknown, cookie = admin) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const ok = async (method: string, path: string, body?: unknown) => {
    const res = await send(method, path, body);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.json)}`).toBeLessThan(300);
    return res.json.data;
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-logical-'));
    process.env.MAYO_SITE_DIR = site;
    if (testDialect === 'mysql') process.env.MAYO_EXPERIMENTAL_MYSQL = '1';
    if (onSqlite) process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Backups',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: testDialect,
        ...(onSqlite ? {} : { databaseUrl: process.env.DATABASE_URL }),
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      ''
    );
    expect(install.status, JSON.stringify(install.json)).toBe(200);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    admin = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  /** Everything the test compares before and after a restore. */
  const state = async () => {
    const records = async (slug: string) => ((await ok('GET', `/api/v1/models/${slug}?limit=100&sort=id`)) as { items: unknown[] }).items;
    return {
      posts: ((await ok('GET', '/api/v1/content/post?limit=100')) as { items: Array<{ slug: string; title: string }> }).items
        .map((p) => `${p.slug}:${p.title}`)
        .sort(),
      models: ((await ok('GET', '/api/v1/schema/models')) as { items: unknown[] }).items,
      category: await records('category'),
      book: await records('book'),
      tag: await records('tag'),
      routes: ((await ok('GET', '/api/v1/routes')) as { items: unknown[] }).items,
      users: ((await ok('GET', '/api/v1/users')) as { items: unknown[] }).items.length,
    };
  };

  it('backs up every table, and a restore after changes brings back the same data', async () => {
    await ok('POST', '/api/v1/schema/models', { slug: 'category', label: 'Category', fields: [{ name: 'name', label: 'Name', type: 'text' }] });
    await ok('POST', '/api/v1/schema/models', { slug: 'tag', label: 'Tag', fields: [{ name: 'name', label: 'Name', type: 'text' }] });
    await ok('POST', '/api/v1/schema/models', {
      slug: 'book',
      label: 'Book',
      publicRead: true,
      publishable: true,
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true },
        { name: 'slug', label: 'Slug', type: 'slug' },
        { name: 'price', label: 'Price', type: 'decimal' },
        { name: 'pages', label: 'Pages', type: 'number' },
        { name: 'in_print', label: 'In print', type: 'boolean' },
        { name: 'meta', label: 'Meta', type: 'json' },
        { name: 'category', label: 'Category', type: 'belongsTo', target: 'category' },
        { name: 'tags', label: 'Tags', type: 'manyToMany', target: 'tag' },
        { name: 'label', label: 'Label', type: 'computed', expression: "concat(upper(title), ' ', price)" },
      ],
    });
    const cat = await ok('POST', '/api/v1/models/category', { name: 'Novels' });
    const tags = [await ok('POST', '/api/v1/models/tag', { name: 'classic' }), await ok('POST', '/api/v1/models/tag', { name: 'long' })];
    for (const [i, title] of ['Emma', 'Dracula', 'Ulysses'].entries()) {
      await ok('POST', '/api/v1/models/book', {
        title,
        slug: title.toLowerCase(),
        price: `1${i}.50`,
        pages: 100 * (i + 1),
        in_print: i % 2 === 0,
        meta: { isbn: `isbn-${i}`, nested: [1, 'two', null] },
        category: cat.id,
        tags: tags.slice(0, i).map((t: { id: string }) => t.id),
        status: i === 0 ? 'draft' : 'published',
      });
    }
    await ok('POST', '/api/v1/content/post', { title: 'Before', slug: 'before', status: 'published' });
    await ok('POST', '/api/v1/routes', { method: 'GET', path: '/books', action: 'list', model: 'book' });
    const before = await state();

    const backupsDir = getBackupsDir(site);
    const fileName = onSqlite
      ? (await createLogicalBackup(getDatabase(), { backupsDir })).fileName
      : ((await ok('POST', '/api/v1/tools/backups', {})) as { backup: { fileName: string } }).backup.fileName;
    expect(fileName).toMatch(/^mayo-backup-.*\.json\.gz$/);
    expect(((await ok('GET', '/api/v1/tools/backups')) as { items: Array<{ fileName: string }> }).items.map((b) => b.fileName)).toContain(fileName);

    const text = gunzipSync(readFileSync(join(backupsDir, fileName))).toString('utf8');
    const lastLine = text.lastIndexOf('{"end"');
    const header = JSON.parse(text.slice(0, text.indexOf('\n'))) as { schemaVersion: number };
    const end = JSON.parse(text.slice(lastLine)) as { tables: Record<string, number>; sha256: string };
    expect(header).toMatchObject({ format: 'mayo-logical-backup', formatVersion: 2, dialect: testDialect });
    expect(header.schemaVersion).toBeGreaterThan(0);
    expect(end.tables).toMatchObject({ users: 1, m_book: 3, m_book__tags: 3, m_category: 1, mayo_models: 3, mayo_routes: 1 });
    // Model DDL snapshots travel too, or a restore/switch would drop rollback history.
    expect(end.tables.mayo_model_snapshots).toBeGreaterThan(0);
    expect(end.sha256).toBe(createHash('sha256').update(text.slice(0, lastLine)).digest('hex'));

    // Change everything: records, a field removed (with its own pre-change backup), a model added, a route and a post.
    await ok('DELETE', `/api/v1/models/book/${(before.book[1] as { id: string }).id}`);
    await ok('PATCH', `/api/v1/models/category/${cat.id}`, { name: 'Changed' });
    const book = (before.models as Array<{ slug: string; fields: Array<{ name: string }> }>).find((m) => m.slug === 'book')!;
    await ok('PUT', '/api/v1/schema/models/book', { ...book, recordCount: undefined, fields: book.fields.filter((f) => f.name !== 'pages'), confirm: true });
    await ok('POST', '/api/v1/schema/models', { slug: 'extra', label: 'Extra', fields: [{ name: 'name', label: 'Name', type: 'text' }] });
    await ok('POST', '/api/v1/models/extra', { name: 'x' });
    await ok('DELETE', `/api/v1/routes/${(before.routes[0] as { id: string }).id}`);
    await ok('POST', '/api/v1/content/post', { title: 'After', slug: 'after', status: 'published' });
    expect(await state()).not.toEqual(before);

    const restored = await send('POST', `/api/v1/tools/backups/${encodeURIComponent(fileName)}/restore`);
    expect(restored.status, JSON.stringify(restored.json)).toBe(200);
    expect(restored.json.data.restoredFrom).toBe(fileName);
    expect(restored.json.data.safetyBackup.fileName).toMatch(onSqlite ? /^pre-restore-.*\.db$/ : /^pre-restore-.*\.json\.gz$/);
    expect(restored.json.data.tables).toMatchObject({ m_book: 3, posts: end.tables.posts, mayo_model_snapshots: end.tables.mayo_model_snapshots });

    expect(await state()).toEqual(before);
    expect((await send('GET', '/api/v1/models/extra')).status).toBe(404);
    expect((await fetch(`${baseUrl}/books`)).status).toBe(200); // no-code routes were rebuilt

    // Restores into another database too (here a fresh SQLite file): same records, relations and computed values.
    const target = createDatabase(join(site, 'data', 'other.db'));
    try {
      runMigrations(target.db);
      await restoreLogicalBackup(target, { fileName, backupsDir });
      const books = (await listRecords(target, 'book', { sort: 'title' })).items;
      expect(books.map((b) => [b.title, b.tags, b.label, b.in_print, b.status])).toEqual(
        (before.book as Array<Record<string, unknown>>)
          .map((b) => [b.title, b.tags, b.label, b.in_print, b.status])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      );
      expect(books[0]!.meta).toEqual({ isbn: 'isbn-1', nested: [1, 'two', null] });
    } finally {
      await target.close();
    }
  });
});
