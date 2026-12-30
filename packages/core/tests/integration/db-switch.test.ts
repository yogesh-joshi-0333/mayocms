import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import mysql from 'mysql2/promise';
import pg from 'pg';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Each needs a throwaway database it may wipe, e.g.
// DATABASE_SWITCH_TEST_URL=postgres://mayo:pass@127.0.0.1:5432/mayo_switch
// DATABASE_SWITCH_MYSQL_URL=mysql://mayo:pass@127.0.0.1:3306/mayo_switch (the user needs CREATE/DROP DATABASE)
interface Target {
  /** Drops and recreates the target database. */
  reset: (url: string) => Promise<void>;
  /** Runs one query on the target and returns its rows. */
  query: (url: string, text: string) => Promise<Array<Record<string, unknown>>>;
}

const postgresTarget: Target = {
  reset: async (url) => {
    const dbName = new URL(url).pathname.slice(1);
    const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).href });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${dbName}"`);
    await admin.end();
  },
  query: async (url, text) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(text)).rows;
    } finally {
      await client.end();
    }
  },
};

const mysqlTarget: Target = {
  reset: async (url) => {
    const dbName = new URL(url).pathname.slice(1);
    const admin = await mysql.createConnection({ uri: Object.assign(new URL(url), { pathname: '/' }).href });
    await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
    await admin.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4`);
    await admin.end();
  },
  query: async (url, text) => {
    const client = await mysql.createConnection({ uri: url });
    try {
      return (await client.query(text.replace(/"/g, '`')))[0] as Array<Record<string, unknown>>;
    } finally {
      await client.end();
    }
  },
};

const targets: Array<[string, 'postgres' | 'mysql', string | undefined, Target]> = [
  ['PostgreSQL', 'postgres', process.env.DATABASE_SWITCH_TEST_URL, postgresTarget],
  ['MySQL', 'mysql', process.env.DATABASE_SWITCH_MYSQL_URL, mysqlTarget],
];

function sqliteCounts(file: string): Record<string, number> {
  const db = new Database(file, { readonly: true });
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%drizzle%' AND name NOT LIKE 'posts_fts%'").all() as Array<{ name: string }>).map((t) => t.name);
  const counts = Object.fromEntries(tables.map((t) => [t, (db.prepare(`SELECT count(*) AS n FROM "${t}"`).get() as { n: number }).n]));
  db.close();
  return counts;
}

describe.each(targets)('F11: mayo db:switch SQLite -> %s -> SQLite', (_name, client, url, target) => {
  const serverUrl = url!;
  let siteDir: string;
  let dbPath: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, client: process.env.DATABASE_CLIENT, url: process.env.DATABASE_URL };

  beforeAll(async () => {
    if (!url) return;
    // Start from an empty target database.
    await target.reset(serverUrl);

    siteDir = mkdtempSync(join(tmpdir(), 'mayo-switch-'));
    dbPath = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = dbPath;
    delete process.env.DATABASE_CLIENT;
    delete process.env.DATABASE_URL;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    const server: Server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown, cookie = '') =>
      fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', {
      siteTitle: 'Switch Me',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const cookie = ((await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' })).headers.get('set-cookie') ?? '').split(';')[0]!;
    const created = await post('/api/v1/content/post', {
      title: 'Moved Post',
      slug: 'moved-post',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'travels between databases' }] }],
    }, cookie);
    expect(created.status).toBe(201);

    // Model Builder data (relations both ways, so the copy must not depend on table order) and a no-code route.
    const model = (body: unknown) => post('/api/v1/schema/models', body, cookie);
    expect((await model({ slug: 'brand', label: 'Brands', fields: [{ name: 'name', label: 'Name', type: 'text', unique: true }] })).status).toBe(201);
    expect((await model({ slug: 'tag', label: 'Tags', fields: [{ name: 'name', label: 'Name', type: 'text' }] })).status).toBe(201);
    expect(
      (await model({
        slug: 'product',
        label: 'Products',
        publicRead: true,
        fields: [
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'price', label: 'Price', type: 'decimal' },
          { name: 'in_stock', label: 'In stock', type: 'boolean' },
          { name: 'brand', label: 'Brand', type: 'belongsTo', target: 'brand' },
          { name: 'tags', label: 'Tags', type: 'manyToMany', target: 'tag' },
          { name: 'parent', label: 'Parent', type: 'belongsTo', target: 'product' },
        ],
      })).status
    ).toBe(201);
    const id = async (path: string, body: unknown) => ((await (await post(path, body, cookie)).json()) as { data: { id: string } }).data.id;
    const brand = await id('/api/v1/models/brand', { name: 'Acme' });
    const tag = await id('/api/v1/models/tag', { name: 'New' });
    const parent = await id('/api/v1/models/product', { name: 'Kit', price: '19.90', in_stock: true, brand, tags: [tag] });
    await id('/api/v1/models/product', { name: 'Part', price: 2, in_stock: false, parent });
    // brand -> product as well (a cycle through belongsTo).
    const json = { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie };
    const brandModel = ((await (await fetch(`${baseUrl}/api/v1/schema/models/brand`, { headers: { Cookie: cookie } })).json()) as { data: { fields: object[] } }).data;
    const put = await fetch(`${baseUrl}/api/v1/schema/models/brand`, {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ ...brandModel, fields: [...brandModel.fields, { name: 'flagship', label: 'Flagship', type: 'belongsTo', target: 'product' }] }),
    });
    expect(put.status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/models/brand/${brand}`, { method: 'PUT', headers: json, body: JSON.stringify({ flagship: parent }) })).status).toBe(200);
    expect((await post('/api/v1/routes', { method: 'GET', path: '/shop', action: 'list', model: 'product' }, cookie)).status).toBe(201);
    // AI settings (scan A15): the AI tables are created on first use and must move too.
    expect((await fetch(`${baseUrl}/api/v1/ai/policy`, { method: 'PUT', headers: json, body: JSON.stringify({ site: 'direct', roles: {} }) })).status).toBe(200);
    server.close();
    closeDatabase();
  });

  afterAll(() => {
    if (!url) return;
    closeDatabase();
    for (const [key, value] of Object.entries({ MAYO_SITE_DIR: prev.site, DATABASE_PATH: prev.db, DATABASE_CLIENT: prev.client, DATABASE_URL: prev.url })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it.skipIf(!url)('copies everything, verifies counts, rewrites .env and refuses a non-empty target', async () => {
    const before = sqliteCounts(dbPath);
    expect(before.posts).toBeGreaterThan(0);

    // --dry-run reaches the target, counts rows, and changes nothing (no .env, no tables).
    const dry = await runCli(['db:switch', '--to', client, '--url', serverUrl, '--dry-run'], { baseDir: siteDir, dbPath });
    expect(dry).toMatch(/Dry run: \d+ rows in \d+ tables would be copied/);
    expect(dry).toMatch(/Nothing was changed/);
    expect(dry).toMatch(/target is empty/);
    expect(dry).not.toContain(serverUrl);
    expect(existsSync(join(siteDir, '.env')) ? readFileSync(join(siteDir, '.env'), 'utf8') : '').not.toContain('DATABASE_CLIENT');
    await expect(target.query(serverUrl, 'SELECT count(*) AS n FROM posts')).rejects.toThrow();
    const unreachable = serverUrl.replace(/@[^/]+/, '@127.0.0.1:1');
    const failed = await runCli(['db:switch', '--to', client, '--url', unreachable, '--dry-run'], { baseDir: siteDir, dbPath }).catch((e: Error) => e.message);
    expect(failed).toMatch(/Dry run: cannot reach the target database/);
    expect(failed).not.toContain('127.0.0.1:1');

    const toServer = await runCli(['db:switch', '--to', client, '--url', serverUrl, '--yes'], { baseDir: siteDir, dbPath });
    expect(toServer).toMatch(/row counts match/);
    const env = readFileSync(join(siteDir, '.env'), 'utf8');
    expect(env).toContain(`DATABASE_CLIENT=${client}\n`);
    expect(env).toContain(`DATABASE_URL=${serverUrl}\n`);

    for (const [table, n] of Object.entries(before)) {
      if (table === 'mayo_site_migrations') continue;
      const rows = await target.query(serverUrl, `SELECT count(*) AS n FROM "${table}"`);
      expect(Number(rows[0]!.n), table).toBe(n);
    }
    const role = await target.query(serverUrl, "SELECT is_system FROM roles WHERE id = 'super-admin'");
    expect(Boolean(role[0]?.is_system)).toBe(true);

    await expect(runCli(['db:switch', '--to', client, '--url', serverUrl, '--yes'], { baseDir: siteDir, dbPath })).rejects.toThrow(/already has Mayo data. Use --force/);

    // Back to SQLite, now running on the server database.
    process.env.DATABASE_CLIENT = client;
    process.env.DATABASE_URL = serverUrl;
    const backPath = join(siteDir, 'data', 'back.db');
    const toSqlite = await runCli(['db:switch', '--to', 'sqlite', '--path', 'data/back.db', '--yes'], { baseDir: siteDir, dbPath });
    expect(toSqlite).toMatch(/row counts match/);
    const envBack = readFileSync(join(siteDir, '.env'), 'utf8');
    expect(envBack).toContain('DATABASE_CLIENT=sqlite\n');
    expect(envBack).not.toContain('DATABASE_URL=');
    expect(envBack).toContain('DATABASE_PATH=data/back.db\n');
    // db:switch also creates bookkeeping tables the source never needed (payments); they must be empty.
    const back = sqliteCounts(backPath);
    expect(back).toMatchObject(before);
    for (const [table, n] of Object.entries(back)) if (!(table in before)) expect(n, table).toBe(0);

    const db = new Database(backPath, { readonly: true });
    expect(db.prepare("SELECT title FROM posts WHERE slug = 'moved-post'").get()).toEqual({ title: 'Moved Post' });
    // Model rows, relations and value types survived both hops (counts of every table are compared above).
    expect(before.m_product).toBe(2);
    expect(before.m_product__tags).toBe(1);
    expect(before.mayo_routes).toBe(1);
    expect(before.mayo_ai_settings).toBe(1);
    expect(db.prepare("SELECT value FROM mayo_ai_settings WHERE name = 'policy'").get()).toEqual({ value: JSON.stringify({ site: 'direct', roles: {} }) });
    expect(db.prepare('SELECT p.name, p.price, p.in_stock, b.name AS brand FROM m_product p LEFT JOIN m_brand b ON b.id = p.brand ORDER BY p.name').all()).toEqual([
      { name: 'Kit', price: 19.9, in_stock: 1, brand: 'Acme' },
      { name: 'Part', price: 2, in_stock: 0, brand: null },
    ]);
    expect(db.prepare("SELECT c.name FROM m_product c JOIN m_product p ON p.id = c.parent WHERE p.name = 'Kit'").all()).toEqual([{ name: 'Part' }]);
    expect(db.prepare('SELECT p.name FROM m_brand b JOIN m_product p ON p.id = b.flagship').all()).toEqual([{ name: 'Kit' }]);
    expect(db.prepare('PRAGMA foreign_key_list(m_product)').all()).toHaveLength(2);
    expect(db.prepare("SELECT is_system FROM roles WHERE id = 'super-admin'").get()).toEqual({ is_system: 1 });
    expect(db.prepare("SELECT title FROM posts_fts WHERE posts_fts MATCH 'travels'").all()).toEqual([{ title: 'Moved Post' }]);
    db.close();

    // The original SQLite file is a non-empty target now: refused without --force.
    await expect(runCli(['db:switch', '--to', 'sqlite', '--yes'], { baseDir: siteDir, dbPath })).rejects.toThrow(/already has Mayo data. Use --force/);
  });
});
