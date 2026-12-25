/**
 * @module db/migrate.ts
 * @description Programmatic Drizzle migration runner for mayo.
 * Used both by the CLI (`db:migrate`) and the Visual Setup Wizard (`/api/v1/setup/install`).
 *
 * Related: TASK-102, TASK-103, TASK-104
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { migrate as migrateMysql } from 'drizzle-orm/mysql2/migrator';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import { execGet } from './async-adapter.js';
import { PACKAGE_DIR } from '../config/paths.js';
import type { DatabaseConnection, MayoDB } from './client.js';
import type { MayoMysqlDB } from './mysql-client.js';
import type { MayoPgDB } from './postgres-client.js';

const DIST_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'dist', 'server', 'db', 'migrations');
const SRC_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'src', 'server', 'db', 'migrations');
const DEFAULT_MIGRATIONS_FOLDER = existsSync(DIST_MIGRATIONS_FOLDER)
  ? DIST_MIGRATIONS_FOLDER
  : SRC_MIGRATIONS_FOLDER;
/** `dist` copy when built, otherwise the source folder (tests, tsx). */
function migrationsFolder(name: string): string {
  const dist = join(PACKAGE_DIR, 'dist', 'server', 'db', name);
  return existsSync(dist) ? dist : join(PACKAGE_DIR, 'src', 'server', 'db', name);
}
const DEFAULT_PG_MIGRATIONS_FOLDER = migrationsFolder('pg-migrations');
const DEFAULT_MYSQL_MIGRATIONS_FOLDER = migrationsFolder('mysql-migrations');

/**
 * Runs all pending SQLite migrations inside Drizzle's transactional migrator.
 */
export function runMigrations(
  db: MayoDB,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER
): void {
  migrate(db, { migrationsFolder });
}

/**
 * Time stamp (`when`) of the newest SQLite migration this Mayo ships. Drizzle stores it as
 * `created_at` in `__drizzle_migrations`, so a database with a later value was made by a newer Mayo.
 */
export function latestMigrationTime(migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER): number {
  const journal = JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as {
    entries: Array<{ when: number }>;
  };
  return Math.max(0, ...journal.entries.map((entry) => entry.when));
}

/** Runs PostgreSQL migrations from the dialect-specific immutable migration folder. */
export async function runPostgresMigrations(
  db: MayoPgDB,
  migrationsFolder: string = DEFAULT_PG_MIGRATIONS_FOLDER
): Promise<void> {
  await migratePostgres(db, { migrationsFolder });
}

/**
 * Runs MySQL / MariaDB migrations. MySQL commits DDL implicitly, so a failed migration can
 * leave earlier statements of it applied (no transactional DDL as on SQLite/PostgreSQL).
 */
export async function runMysqlMigrations(
  db: MayoMysqlDB,
  migrationsFolder: string = DEFAULT_MYSQL_MIGRATIONS_FOLDER
): Promise<void> {
  await migrateMysql(db, { migrationsFolder });
}

/** Arbitrary constant shared by every Mayo instance ("MAYO" in ASCII). */
const PG_MIGRATION_LOCK_KEY = 1296125263;
const MYSQL_MIGRATION_LOCK_NAME = 'mayo_migrations';
const MYSQL_LOCK_WAIT_SECONDS = 120;

interface PgLockClient {
  query: (text: string, params?: unknown[]) => Promise<unknown>;
  release: () => void;
}

/**
 * Runs `fn` while holding a database-wide advisory lock, so two instances booting at once
 * migrate one after the other (the second finds nothing pending) instead of racing.
 */
export async function withMigrationLock<T>(connection: DatabaseConnection, fn: () => Promise<T>): Promise<T> {
  if (connection.postgres) {
    const pool = connection.postgres.pool as unknown as { connect?: () => Promise<PgLockClient> };
    if (!pool.connect) return fn();
    const client = await pool.connect();
    try {
      // Held by a transaction, not the session: behind a pooler (PgBouncer, Neon) an unlock can reach another
      // session, and the lock would stay taken for good.
      await client.query('BEGIN');
      try {
        await client.query('SELECT pg_advisory_xact_lock($1)', [PG_MIGRATION_LOCK_KEY]);
        return await fn();
      } finally {
        await client.query('COMMIT');
      }
    } finally {
      client.release();
    }
  }
  if (connection.mysql) {
    const conn = await connection.mysql.pool.getConnection();
    try {
      const [rows] = await conn.query('SELECT GET_LOCK(?, ?) AS got', [MYSQL_MIGRATION_LOCK_NAME, MYSQL_LOCK_WAIT_SECONDS]);
      const got = Number((rows as Array<{ got: unknown }>)[0]?.got);
      if (got !== 1) throw new Error('Could not get the migration lock: another Mayo instance is still migrating. Try again.');
      try {
        return await fn();
      } finally {
        await conn.query('SELECT RELEASE_LOCK(?)', [MYSQL_MIGRATION_LOCK_NAME]);
      }
    } finally {
      conn.release();
    }
  }
  return fn();
}

/** Runs Mayo's own migrations for whichever engine `connection` uses (one instance at a time). */
export async function runDialectMigrations(connection: DatabaseConnection): Promise<void> {
  await withMigrationLock(connection, async () => {
    if (connection.mysql) await runMysqlMigrations(connection.mysql.db);
    else if (connection.postgres) await runPostgresMigrations(connection.postgres.db);
    else runMigrations(connection.db);
  });
}

/** Newest `created_at` Drizzle recorded as applied, or null when nothing was applied yet. */
async function lastAppliedMigration(connection: DatabaseConnection): Promise<number | null> {
  try {
    if (connection.postgres) {
      const res = (await connection.postgres.pool.query(
        'SELECT max(created_at) AS last FROM drizzle."__drizzle_migrations"'
      )) as { rows: Array<{ last: string | number | null }> };
      const last = res.rows[0]?.last;
      return last == null ? null : Number(last);
    }
    if (connection.mysql) {
      const [rows] = await connection.mysql.pool.query('SELECT max(created_at) AS last FROM `__drizzle_migrations`');
      const last = (rows as Array<{ last: string | number | null }>)[0]?.last;
      return last == null ? null : Number(last);
    }
    const stmt = connection.sqlite?.prepare('SELECT max(created_at) AS last FROM "__drizzle_migrations"');
    const row = stmt ? await execGet<{ last: number | null }>(stmt as unknown as { get: () => { last: number | null } }) : undefined;
    return row?.last == null ? null : Number(row.last);
  } catch {
    return null; // migrations table does not exist yet: everything is pending
  }
}

/**
 * Mayo's own migrations that this build ships but the database has not applied yet
 * (same rule as Drizzle's migrator: newer than the last applied one). Read-only.
 */
export async function pendingMigrations(
  connection: DatabaseConnection,
  folders: Partial<Record<DatabaseConnection['dialect'], string>> = {}
): Promise<string[]> {
  const folder =
    folders[connection.dialect] ??
    (connection.postgres
      ? DEFAULT_PG_MIGRATIONS_FOLDER
      : connection.mysql
        ? DEFAULT_MYSQL_MIGRATIONS_FOLDER
        : DEFAULT_MIGRATIONS_FOLDER);
  const files = readMigrationFiles({ migrationsFolder: folder });
  const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  const last = await lastAppliedMigration(connection);
  return files
    .map((file, index) => ({ tag: journal.entries[index]?.tag ?? String(file.folderMillis), when: file.folderMillis }))
    .filter((m) => last === null || m.when > last)
    .map((m) => m.tag);
}
