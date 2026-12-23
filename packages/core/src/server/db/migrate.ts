/**
 * @module db/migrate.ts
 * @description Programmatic Drizzle migration runner for mayo.
 * Used both by the CLI (`db:migrate`) and the Visual Setup Wizard (`/api/v1/setup/install`).
 *
 * Related: TASK-102, TASK-103, TASK-104
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { migrate as migrateMysql } from 'drizzle-orm/mysql2/migrator';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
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

/** Runs Mayo's own migrations for whichever engine `connection` uses. */
export async function runDialectMigrations(connection: DatabaseConnection): Promise<void> {
  if (connection.mysql) await runMysqlMigrations(connection.mysql.db);
  else if (connection.postgres) await runPostgresMigrations(connection.postgres.db);
  else runMigrations(connection.db);
}
