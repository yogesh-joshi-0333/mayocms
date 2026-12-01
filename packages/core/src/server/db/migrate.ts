/**
 * @module db/migrate.ts
 * @description Programmatic Drizzle migration runner for mayo.
 * Used both by the CLI (`db:migrate`) and the Visual Setup Wizard (`/api/v1/setup/install`).
 *
 * Related: TASK-102, TASK-103, TASK-104
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import { PACKAGE_DIR } from '../config/paths.js';
import type { MayoDB } from './client.js';
import type { MayoPgDB } from './postgres-client.js';

const DIST_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'dist', 'server', 'db', 'migrations');
const SRC_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'src', 'server', 'db', 'migrations');
const DEFAULT_MIGRATIONS_FOLDER = existsSync(DIST_MIGRATIONS_FOLDER)
  ? DIST_MIGRATIONS_FOLDER
  : SRC_MIGRATIONS_FOLDER;
const DIST_PG_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'dist', 'server', 'db', 'pg-migrations');
const SRC_PG_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'src', 'server', 'db', 'pg-migrations');
const DEFAULT_PG_MIGRATIONS_FOLDER = existsSync(DIST_PG_MIGRATIONS_FOLDER)
  ? DIST_PG_MIGRATIONS_FOLDER
  : SRC_PG_MIGRATIONS_FOLDER;

/**
 * Runs all pending SQLite migrations inside Drizzle's transactional migrator.
 */
export function runMigrations(
  db: MayoDB,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER
): void {
  migrate(db, { migrationsFolder });
}

/** Runs PostgreSQL migrations from the dialect-specific immutable migration folder. */
export async function runPostgresMigrations(
  db: MayoPgDB,
  migrationsFolder: string = DEFAULT_PG_MIGRATIONS_FOLDER
): Promise<void> {
  await migratePostgres(db, { migrationsFolder });
}
