/**
 * @module db/migrate.ts
 * @description Programmatic Drizzle migration runner for astro-press.
 * Used both by the CLI (`db:migrate`) and the Visual Setup Wizard (`/api/v1/setup/install`).
 *
 * Related: TASK-102, TASK-103, TASK-104
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { PACKAGE_DIR } from '../config/paths.js';
import type { AstroPressDB } from './client.js';

const DIST_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'dist', 'server', 'db', 'migrations');
const SRC_MIGRATIONS_FOLDER = join(PACKAGE_DIR, 'src', 'server', 'db', 'migrations');
const DEFAULT_MIGRATIONS_FOLDER = existsSync(DIST_MIGRATIONS_FOLDER)
  ? DIST_MIGRATIONS_FOLDER
  : SRC_MIGRATIONS_FOLDER;

/**
 * Runs all pending SQLite migrations inside Drizzle's transactional migrator.
 */
export function runMigrations(
  db: AstroPressDB,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER
): void {
  migrate(db, { migrationsFolder });
}
