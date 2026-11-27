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

export type AstroPressDB = BetterSQLite3Database<typeof schema>;

export interface DatabaseConnection {
  db: AstroPressDB;
  sqlite: Database.Database;
  close: () => void;
}

function getDefaultDbPath(): string {
  return join(getSiteDir(), 'data', 'astro-press.db');
}

let singletonConnection: DatabaseConnection | null = null;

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
  if (!singletonConnection) {
    singletonConnection = createDatabase(dbPath);
  }
  return singletonConnection;
}

/**
 * Closes and resets the singleton database connection (primarily for graceful shutdown & tests).
 */
export function closeDatabase(): void {
  if (singletonConnection) {
    singletonConnection.close();
    singletonConnection = null;
  }
}
