/**
 * @module db/migrate.ts
 * @description Programmatic Drizzle migration runner for astro-press.
 * Used both by the CLI (`db:migrate`) and the Visual Setup Wizard (`/api/v1/setup/install`).
 *
 * Related: TASK-102, TASK-103, TASK-104
 */

import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { AstroPressDB } from './client.js';

const DEFAULT_MIGRATIONS_FOLDER = join(process.cwd(), 'src', 'server', 'db', 'migrations');

/**
 * Runs all pending SQLite migrations inside Drizzle's transactional migrator.
 */
export function runMigrations(
  db: AstroPressDB,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER
): void {
  migrate(db, { migrationsFolder });
}
