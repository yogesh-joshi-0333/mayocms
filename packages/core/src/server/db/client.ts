/**
 * @module db/client.ts
 * @description SQLite + Drizzle ORM database client with Write-Ahead Logging (WAL) tuning.
 *
 * Related: TASK-102, architecture/database-design.md, architecture/scalability-and-performance.md
 */

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { getSiteDir } from '../config/paths.js';
import * as schema from './schema.js';

export type MayoDB = BetterSQLite3Database<typeof schema>;

export interface DatabaseConnection {
  db: MayoDB;
  sqlite: Database.Database;
  close: () => void;
}

function getDefaultDbPath(): string {
  return join(getSiteDir(), 'data', 'mayo.db');
}

// Stored on globalThis because the Astro SSR bundle carries its own copy of this module;
// a module-level variable would give it a second connection that closeDatabase() never closes.
const SINGLETON_KEY = Symbol.for('mayo.db.singleton');
const store = globalThis as typeof globalThis & { [SINGLETON_KEY]?: DatabaseConnection | null };

/**
 * Applies production-tuned SQLite PRAGMAs (WAL mode, busy timeout, foreign keys).
 * Note: `:memory:` databases do not support WAL journal_mode (SQLite returns 'memory').
 */
function configurePragmas(sqlite: Database.Database, isMemory: boolean): void {
  if (!isMemory) {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('wal_autocheckpoint = 1000');
  }
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('cache_size = -64000'); // 64MB page cache
  sqlite.pragma('temp_store = MEMORY');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('foreign_keys = ON');
}

/**
 * Creates a new SQLite + Drizzle database connection.
 * Pass `':memory:'` for isolated unit/integration tests.
 */
export function createDatabase(dbPath: string = process.env.DATABASE_PATH ?? getDefaultDbPath()): DatabaseConnection {
  const isMemory = dbPath === ':memory:';

  if (!isMemory) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  configurePragmas(sqlite, isMemory);

  const db = drizzle(sqlite, { schema });

  return {
    db,
    sqlite,
    close: () => {
      if (sqlite.open) {
        sqlite.close();
      }
    },
  };
}

/**
 * Returns the shared singleton database connection for the server runtime.
 */
export function getDatabase(dbPath?: string): DatabaseConnection {
  return (store[SINGLETON_KEY] ??= createDatabase(dbPath));
}

export type DatabaseDialect = 'sqlite' | 'postgres';

/**
 * Resolves active database dialect from environment configuration.
 * SQLite remains the zero-config default unless DATABASE_CLIENT=postgres or a postgres:// DATABASE_URL is set.
 */
export function detectDatabaseDialect(
  env: { DATABASE_CLIENT?: string; DATABASE_URL?: string } = process.env
): DatabaseDialect {
  if (env.DATABASE_CLIENT === 'postgres') return 'postgres';
  if (env.DATABASE_URL && /^postgres(ql)?:\/\//i.test(env.DATABASE_URL)) {
    return 'postgres';
  }
  return 'sqlite';
}

/**
 * Closes and resets the singleton database connection (primarily for graceful shutdown & tests).
 */
export function closeDatabase(): void {
  store[SINGLETON_KEY]?.close();
  store[SINGLETON_KEY] = null;
}
