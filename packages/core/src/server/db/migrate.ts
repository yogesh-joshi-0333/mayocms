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
 *
 * Foreign keys are switched OFF around the run and back ON after it: that is
 * SQLite's recommended procedure for a table rebuild (0032 posts.parent_id),
 * where renaming the old table with keys ON would rewrite the child tables'
 * references and dropping it would cascade-delete their rows. The pragma is
 * a no-op inside a transaction, so it has to be toggled here, outside
 * Drizzle's BEGIN/COMMIT. Afterwards the posts parent key is checked, so a
 * rebuild that left a dangling parent fails the boot instead of shipping.
 */
export function runMigrations(
  db: MayoDB,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER
): void {
  const sqlite = (
    db as unknown as {
      $client?: {
        pragma: (source: string) => unknown;
        prepare: (source: string) => { all: () => Array<Record<string, unknown>> };
      };
    }
  ).$client;
  if (!sqlite) {
    migrate(db, { migrationsFolder });
    return;
  }
  sqlite.pragma('foreign_keys = OFF');
  try {
    migrate(db, { migrationsFolder });
  } finally {
    sqlite.pragma('foreign_keys = ON');
  }
  const parentKey = sqlite
    .prepare("PRAGMA foreign_key_list('posts')")
    .all()
    .find((row) => row.from === 'parent_id');
  if (parentKey) {
    const violations = sqlite
      .prepare("PRAGMA foreign_key_check('posts')")
      .all()
      .filter((row) => row.fkid === parentKey.id);
    if (violations.length > 0) {
      throw new Error(
        `Database update left ${violations.length} post(s) pointing at a parent post that does not exist. Restore the backup taken before the update, or clear those parent links by hand, then start Mayo again.`
      );
    }
  }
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

/** Thrown when the database must not be migrated or booted: half-applied migration or a newer database. */
export class MigrationStateError extends Error {
  constructor(
    message: string,
    readonly code: 'MIGRATION_FAILED' | 'DATABASE_NEWER' | 'NO_DOWN_MIGRATION'
  ) {
    super(message);
    this.name = 'MigrationStateError';
  }
}

const STATE_TABLE = 'mayo_migration_state';

/** Runs one statement on whichever engine `connection` uses; `?` placeholders for all three. */
async function sqlRun(connection: DatabaseConnection, sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  if (connection.postgres) {
    let n = 0;
    const res = (await connection.postgres.pool.query(sql.replace(/\?/g, () => `$${++n}`), params)) as { rows?: Array<Record<string, unknown>> };
    return res.rows ?? [];
  }
  if (connection.mysql) {
    const [rows] = await connection.mysql.pool.query(sql, params);
    return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  }
  const stmt = connection.sqlite?.prepare(sql);
  if (!stmt) return [];
  if (/^\s*select/i.test(sql)) return stmt.all(...params) as Array<Record<string, unknown>>;
  stmt.run(...params);
  return [];
}

async function readState(connection: DatabaseConnection): Promise<{ status: string; detail: string | null } | null> {
  await sqlRun(
    connection,
    `CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (id INTEGER PRIMARY KEY, status VARCHAR(16) NOT NULL, detail TEXT, updated_at VARCHAR(40) NOT NULL)`
  );
  const rows = await sqlRun(connection, `SELECT status, detail FROM ${STATE_TABLE} WHERE id = 1`);
  const row = rows[0];
  return row ? { status: String(row.status), detail: row.detail == null ? null : String(row.detail) } : null;
}

async function writeState(connection: DatabaseConnection, status: 'running' | 'failed' | 'ok', detail: string | null = null): Promise<void> {
  await sqlRun(connection, `DELETE FROM ${STATE_TABLE} WHERE id = 1`);
  await sqlRun(connection, `INSERT INTO ${STATE_TABLE} (id, status, detail, updated_at) VALUES (1, ?, ?, ?)`, [
    status,
    detail,
    new Date().toISOString(),
  ]);
}

const RECOVERY_GUIDE =
  'Restore the database backup taken before the update (mayo db:restore), or repair the schema by hand, ' +
  'then start Mayo once with MAYO_MIGRATION_RECOVERED=1 to clear this state. Do not just retry: a half-applied migration can fail again.';

/**
 * Runs Mayo's own migrations for whichever engine `connection` uses (one instance at a time).
 * Refuses to touch a database that is newer than this build, or whose last migration did not finish
 * (MySQL DDL is not transactional, so a crash can leave half a migration behind).
 */
export async function runDialectMigrations(connection: DatabaseConnection, folders: Partial<Record<DatabaseConnection['dialect'], string>> = {}): Promise<void> {
  await withMigrationLock(connection, async () => {
    const folder =
      folders[connection.dialect] ??
      (connection.postgres ? DEFAULT_PG_MIGRATIONS_FOLDER : connection.mysql ? DEFAULT_MYSQL_MIGRATIONS_FOLDER : DEFAULT_MIGRATIONS_FOLDER);

    const last = await lastAppliedMigration(connection);
    if (last !== null && last > latestMigrationTime(folder)) {
      throw new MigrationStateError(
        'This database was made by a newer Mayo than the one you are running. Start the newer version, or restore a backup made before the update. Mayo will not start to protect your data.',
        'DATABASE_NEWER'
      );
    }

    const state = await readState(connection);
    if (state && state.status !== 'ok') {
      if (process.env.MAYO_MIGRATION_RECOVERED === '1') {
        await writeState(connection, 'ok');
      } else {
        throw new MigrationStateError(
          `The last database update did not finish (${state.status}${state.detail ? `: ${state.detail}` : ''}). ${RECOVERY_GUIDE}`,
          'MIGRATION_FAILED'
        );
      }
    }

    const pending = await pendingMigrations(connection, { [connection.dialect]: folder });
    if (pending.length === 0) return;

    await writeState(connection, 'running', pending.join(','));
    try {
      if (connection.mysql) await runMysqlMigrations(connection.mysql.db, folder);
      else if (connection.postgres) await runPostgresMigrations(connection.postgres.db, folder);
      else runMigrations(connection.db, folder);
    } catch (err) {
      await writeState(connection, 'failed', (err instanceof Error ? err.message : String(err)).slice(0, 500)).catch(() => undefined);
      throw err;
    }
    await writeState(connection, 'ok');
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

/**
 * Undoes the newest applied migration, but only when the build ships `<tag>.down.sql` next to it
 * (`mayo db:rollback`). Without that file nothing is touched: the safe way back is the backup.
 * Statements in the file are separated by `--> statement-breakpoint`. Returns the tag that was undone.
 */
export async function rollbackLastMigration(
  connection: DatabaseConnection,
  folders: Partial<Record<DatabaseConnection['dialect'], string>> = {},
  beforeUndo?: () => Promise<void>
): Promise<string> {
  const folder =
    folders[connection.dialect] ??
    (connection.postgres ? DEFAULT_PG_MIGRATIONS_FOLDER : connection.mysql ? DEFAULT_MYSQL_MIGRATIONS_FOLDER : DEFAULT_MIGRATIONS_FOLDER);
  return withMigrationLock(connection, async () => {
    const last = await lastAppliedMigration(connection);
    if (last === null) throw new MigrationStateError('No migration has been applied, so there is nothing to undo.', 'NO_DOWN_MIGRATION');
    const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{ tag: string; when: number }>;
    };
    const entry = journal.entries.find((e) => e.when === last);
    if (!entry) {
      throw new MigrationStateError('The newest applied migration is not known to this build, so it cannot be undone here.', 'NO_DOWN_MIGRATION');
    }
    const downFile = join(folder, `${entry.tag}.down.sql`);
    if (!existsSync(downFile)) {
      throw new MigrationStateError(
        `Migration ${entry.tag} has no ${entry.tag}.down.sql, so it cannot be undone. Restore the backup taken before the update instead (mayo db:restore).`,
        'NO_DOWN_MIGRATION'
      );
    }
    const statements = readFileSync(downFile, 'utf8')
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean);
    await beforeUndo?.();
    await writeState(connection, 'running', `rollback ${entry.tag}`);
    try {
      for (const statement of statements) await sqlRun(connection, statement);
      const table = connection.postgres ? 'drizzle."__drizzle_migrations"' : connection.mysql ? '`__drizzle_migrations`' : '"__drizzle_migrations"';
      await sqlRun(connection, `DELETE FROM ${table} WHERE created_at = ?`, [entry.when]);
    } catch (err) {
      await writeState(connection, 'failed', (err instanceof Error ? err.message : String(err)).slice(0, 500)).catch(() => undefined);
      throw err;
    }
    await writeState(connection, 'ok');
    return entry.tag;
  });
}
