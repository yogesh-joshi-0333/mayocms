/**
 * @module db/async-adapter.ts
 * @description Dialect-neutral async database execution helpers.
 * Bridges synchronous better-sqlite3 Drizzle queries (`.get()`, `.all()`, `.run()`)
 * and asynchronous node-postgres Drizzle queries (Promise/thenable) behind a single
 * `await`-able interface so services can be migrated incrementally to async-safe code.
 */

import { sql } from 'drizzle-orm';

export type SyncOrAsyncQuery<T> =
  | Promise<T>
  | PromiseLike<T>
  | { get: () => T; all?: () => T[]; run?: () => unknown };

export async function execGet<T>(
  query: PromiseLike<T[]> | { get: () => T | undefined }
): Promise<T | undefined> {
  if (typeof (query as { get?: unknown }).get === 'function') {
    return (query as { get: () => T | undefined }).get();
  }
  const rows = await (query as PromiseLike<T[]>);
  return rows[0];
}

export async function execAll<T>(
  query: PromiseLike<T[]> | { all: () => T[] }
): Promise<T[]> {
  if (typeof (query as { all?: unknown }).all === 'function') {
    return (query as { all: () => T[] }).all();
  }
  return await (query as PromiseLike<T[]>);
}

export async function execRun(
  query: PromiseLike<unknown> | { run: () => unknown }
): Promise<void> {
  if (typeof (query as { run?: unknown }).run === 'function') {
    (query as { run: () => unknown }).run();
    return;
  }
  await (query as PromiseLike<unknown>);
}

/**
 * Runs an async transaction callback on either SQLite (better-sqlite3) or PostgreSQL (node-postgres).
 */
export async function execTransaction<TDB extends { transaction: unknown; run?: unknown; $client?: unknown }, TResult>(
  db: TDB,
  fn: (tx: TDB) => Promise<TResult>
): Promise<TResult> {
  // better-sqlite3 exposes `.run` on db and does not allow async callbacks in `db.transaction()`.
  const isSqlite = typeof db.run === 'function';
  if (!isSqlite) {
    return await (db.transaction as (cb: (tx: TDB) => Promise<TResult>) => Promise<TResult>)(fn);
  }

  const sqliteDb = db as unknown as { run: (q: ReturnType<typeof sql.raw>) => unknown };
  sqliteDb.run(sql.raw('BEGIN'));
  try {
    const result = await fn(db);
    sqliteDb.run(sql.raw('COMMIT'));
    return result;
  } catch (err) {
    try {
      sqliteDb.run(sql.raw('ROLLBACK'));
    } catch {
      // Ignore rollback error if transaction already closed
    }
    throw err;
  }
}
