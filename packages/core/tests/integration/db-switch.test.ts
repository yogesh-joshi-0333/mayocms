import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import pg from 'pg';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Needs a throwaway PostgreSQL database it may wipe, e.g.
// DATABASE_SWITCH_TEST_URL=postgres://mayo:pass@127.0.0.1:5432/mayo_switch
const pgUrl = process.env.DATABASE_SWITCH_TEST_URL;

function sqliteCounts(file: string): Record<string, number> {
  const db = new Database(file, { readonly: true });
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%drizzle%' AND name NOT LIKE 'posts_fts%'").all() as Array<{ name: string }>).map((t) => t.name);
  const counts = Object.fromEntries(tables.map((t) => [t, (db.prepare(`SELECT count(*) AS n FROM "${t}"`).get() as { n: number }).n]));
  db.close();
  return counts;
}

describe.skipIf(!pgUrl)('F11: mayo db:switch SQLite -> PostgreSQL -> SQLite', () => {
  let siteDir: string;
  let dbPath: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, client: process.env.DATABASE_CLIENT, url: process.env.DATABASE_URL };

  beforeAll(async () => {
    // Start from an empty target database.
    const target = new URL(pgUrl!);
    const dbName = target.pathname.slice(1);
    const admin = new pg.Client({ connectionString: Object.assign(new URL(pgUrl!), { pathname: '/postgres' }).href });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${dbName}"`);
    await admin.end();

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
    server.close();
    closeDatabase();
  });

  afterAll(() => {
    closeDatabase();
    for (const [key, value] of Object.entries({ MAYO_SITE_DIR: prev.site, DATABASE_PATH: prev.db, DATABASE_CLIENT: prev.client, DATABASE_URL: prev.url })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('copies everything, verifies counts, rewrites .env and refuses a non-empty target', async () => {
    const before = sqliteCounts(dbPath);
    expect(before.posts).toBeGreaterThan(0);

    const toPg = await runCli(['db:switch', '--to', 'postgres', '--url', pgUrl!], { baseDir: siteDir, dbPath });
    expect(toPg).toMatch(/row counts match/);
    const env = readFileSync(join(siteDir, '.env'), 'utf8');
    expect(env).toContain('DATABASE_CLIENT=postgres\n');
    expect(env).toContain(`DATABASE_URL=${pgUrl}\n`);

    const client = new pg.Client({ connectionString: pgUrl });
    await client.connect();
    for (const [table, n] of Object.entries(before)) {
      if (table === 'mayo_site_migrations') continue;
      const res = await client.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}"`);
      expect(Number(res.rows[0]!.n), table).toBe(n);
    }
    const role = await client.query<{ is_system: boolean }>("SELECT is_system FROM roles WHERE id = 'super-admin'");
    expect(role.rows[0]?.is_system).toBe(true);
    await client.end();

    await expect(runCli(['db:switch', '--to', 'postgres', '--url', pgUrl!], { baseDir: siteDir, dbPath })).rejects.toThrow(/already has Mayo data. Use --force/);

    // Back to SQLite, now running on PostgreSQL.
    process.env.DATABASE_CLIENT = 'postgres';
    process.env.DATABASE_URL = pgUrl;
    const backPath = join(siteDir, 'data', 'back.db');
    const toSqlite = await runCli(['db:switch', '--to', 'sqlite', '--path', 'data/back.db'], { baseDir: siteDir, dbPath });
    expect(toSqlite).toMatch(/row counts match/);
    const envBack = readFileSync(join(siteDir, '.env'), 'utf8');
    expect(envBack).toContain('DATABASE_CLIENT=sqlite\n');
    expect(envBack).not.toContain('DATABASE_URL=');
    expect(envBack).toContain('DATABASE_PATH=data/back.db\n');
    expect(sqliteCounts(backPath)).toEqual(before);

    const db = new Database(backPath, { readonly: true });
    expect(db.prepare("SELECT title FROM posts WHERE slug = 'moved-post'").get()).toEqual({ title: 'Moved Post' });
    expect(db.prepare("SELECT is_system FROM roles WHERE id = 'super-admin'").get()).toEqual({ is_system: 1 });
    expect(db.prepare("SELECT title FROM posts_fts WHERE posts_fts MATCH 'travels'").all()).toEqual([{ title: 'Moved Post' }]);
    db.close();

    // The original SQLite file is a non-empty target now: refused without --force.
    await expect(runCli(['db:switch', '--to', 'sqlite'], { baseDir: siteDir, dbPath })).rejects.toThrow(/already has Mayo data. Use --force/);
  });
});
