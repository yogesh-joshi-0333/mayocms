import { describe, it, expect, afterAll } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { DatabaseConnection } from '../../src/server/db/client.js';
import { createServerDatabase } from '../../src/server/db/client.js';
import { latestMigrationTime, pendingMigrations, runDialectMigrations } from '../../src/server/db/migrate.js';
import { testDialect } from '../helpers/dialect.js';

// Upgrade from the release before ("N-1" to "N") on the engine this run targets: build the database with all
// migrations but the newest ones, put a site's data in it, start the current build, and check nothing is lost and
// nothing is left pending. SQLite runs in `npm test`; PostgreSQL and MySQL/MariaDB in `test:postgres` / `test:mysql`
// (the setup file hands each test file its own empty database in DATABASE_URL).
const FOLDER_NAME = { sqlite: 'migrations', postgres: 'pg-migrations', mysql: 'mysql-migrations' } as const;
const SOURCE = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', FOLDER_NAME[testDialect]);
const journal = JSON.parse(readFileSync(join(SOURCE, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] };
const work = mkdtempSync(join(tmpdir(), 'mayo-upgrade-n1-'));
let connection: DatabaseConnection | undefined;

afterAll(async () => {
  await connection?.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function open(): DatabaseConnection {
  if (testDialect === 'sqlite') {
    const sqlite = new Database(join(work, 'old-site.sqlite'));
    return { db: drizzle(sqlite) as unknown as DatabaseConnection['db'], dialect: 'sqlite', sqlite, close: () => sqlite.close() };
  }
  return createServerDatabase(testDialect, process.env.DATABASE_URL!);
}

async function run(c: DatabaseConnection, sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  if (c.postgres) {
    let n = 0;
    return (await c.postgres.pool.query(sql.replace(/\?/g, () => `$${++n}`), params)).rows as Array<Record<string, unknown>>;
  }
  if (c.mysql) {
    const [rows] = await c.mysql.pool.query(sql, params);
    return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  }
  const stmt = c.sqlite!.prepare(sql);
  return stmt.reader ? (stmt.all(...params) as Array<Record<string, unknown>>) : (stmt.run(...params), []);
}

describe(`upgrade from the previous release keeps the site (${testDialect})`, () => {
  it('applies the newest migration(s) on top of an older database without losing data', async () => {
    const total = journal.entries.length;
    expect(total).toBeGreaterThan(2);
    const older = join(work, 'older-release');
    cpSync(SOURCE, older, { recursive: true });
    writeFileSync(join(older, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, total - 1) }));

    connection = open();
    // The old release starts: everything but the newest migration, and a site that has been in use.
    await runDialectMigrations(connection, { [testDialect]: older });
    expect((await pendingMigrations(connection, { [testDialect]: SOURCE })).length).toBe(1);
    await run(connection, 'INSERT INTO site_settings (`key`, value) VALUES (?, ?)'.replace(/`/g, testDialect === 'mysql' ? '`' : '"'), ['upgrade_probe', 'kept']);

    // The new release starts on the same database.
    await runDialectMigrations(connection, { [testDialect]: SOURCE });
    expect(await pendingMigrations(connection, { [testDialect]: SOURCE })).toEqual([]);

    const rows = await run(connection, 'SELECT value FROM site_settings WHERE ' + (testDialect === 'mysql' ? '`key`' : '"key"') + ' = ?', ['upgrade_probe']);
    expect(rows.map((r) => r.value)).toEqual(['kept']);

    // A second start finds nothing to do and is harmless.
    await runDialectMigrations(connection, { [testDialect]: SOURCE });
    const state = await run(connection, 'SELECT status FROM mayo_migration_state WHERE id = 1');
    expect(state.map((r) => r.status)).toEqual(['ok']);
    expect(latestMigrationTime(SOURCE)).toBeGreaterThan(0);
  });
});
