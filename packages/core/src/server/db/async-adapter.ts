/**
 * @module db/async-adapter.ts
 * @description Dialect-neutral async database execution helpers.
 * Bridges synchronous better-sqlite3 Drizzle queries (`.get()`, `.all()`, `.run()`)
 * and asynchronous node-postgres Drizzle queries (Promise/thenable) behind a single
 * `await`-able interface so services can be migrated incrementally to async-safe code.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';

/*
 * SQLite uses one shared connection. A transaction stays open across `await`s, so without
 * coordination (a) a second execTransaction hits "cannot start a transaction within a
 * transaction" and (b) unrelated queries run *inside* someone else's open transaction and are
 * rolled back with it. We serialise SQLite transactions and make adapter calls from outside
 * the active transaction wait until it finishes. Code inside the transaction is recognised via
 * AsyncLocalStorage. Raw `.get()/.all()/.run()` calls that bypass this adapter are not covered;
 * Phase 2 migrates them.
 */
const txContext = new AsyncLocalStorage<{ inTx: true }>();
let sqliteTxTail: Promise<void> = Promise.resolve();
let sqliteTxActive: Promise<void> | null = null;

/** Lets raw SQLite calls outside the adapter wait for another caller's open transaction. */
export async function waitForForeignSqliteTx(): Promise<void> {
  while (sqliteTxActive && !txContext.getStore()) {
    await sqliteTxActive;
  }
}

export type SyncOrAsyncQuery<T> =
  | Promise<T>
  | PromiseLike<T>
  | { get: () => T; all?: () => T[]; run?: () => unknown };

export async function execGet<T>(
  query: PromiseLike<T[]> | { get: () => T | undefined }
): Promise<T | undefined> {
  if (typeof (query as { get?: unknown }).get === 'function') {
    await waitForForeignSqliteTx();
    return (query as { get: () => T | undefined }).get();
  }
  const rows = await (query as PromiseLike<T[]>);
  return rows[0];
}

export async function execAll<T>(
  query: PromiseLike<T[]> | { all: () => T[] }
): Promise<T[]> {
  if (typeof (query as { all?: unknown }).all === 'function') {
    await waitForForeignSqliteTx();
    return (query as { all: () => T[] }).all();
  }
  return await (query as PromiseLike<T[]>);
}

export async function execRun(
  query: PromiseLike<unknown> | { run: () => unknown }
): Promise<void> {
  if (typeof (query as { run?: unknown }).run === 'function') {
    await waitForForeignSqliteTx();
    (query as { run: () => unknown }).run();
    return;
  }
  await (query as PromiseLike<unknown>);
}

/**
 * `UPDATE … RETURNING` for one row. MySQL has no RETURNING: there the update runs and, if it
 * matched a row, `reread` fetches it (run both in one transaction when that must be atomic).
 */
export async function execUpdateReturning<T>(
  update: PromiseLike<unknown> & { returning?: () => unknown },
  reread: () => PromiseLike<T[]> | { get: () => T | undefined }
): Promise<T | undefined> {
  if (typeof update.returning === 'function') {
    return await execGet(update.returning() as PromiseLike<T[]> | { get: () => T | undefined });
  }
  const [result] = (await update) as [{ affectedRows: number }];
  return result.affectedRows > 0 ? await execGet(reread()) : undefined;
}

/**
 * Runs an async transaction callback on SQLite (better-sqlite3), PostgreSQL (node-postgres) or MySQL (mysql2).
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

  // Nested call from inside an active transaction: just run in it.
  if (txContext.getStore()) {
    return await fn(db);
  }

  let release!: () => void;
  const done = new Promise<void>((r) => (release = r));
  const previous = sqliteTxTail;
  sqliteTxTail = previous.then(() => done);
  await previous;
  // Let adapter calls already waiting on the previous transaction run before we BEGIN.
  await waitForForeignSqliteTx();
  sqliteTxActive = done;

  const sqliteDb = db as unknown as { run: (q: ReturnType<typeof sql.raw>) => unknown };
  try {
    return await txContext.run({ inTx: true }, async () => {
      sqliteDb.run(sql.raw('BEGIN'));
      try {
        const result = await fn(db);
        sqliteDb.run(sql.raw('COMMIT'));
        return result;
      } catch (err) {
        try {
          sqliteDb.run(sql.raw('ROLLBACK'));
        } catch {
          // Transaction already closed by SQLite (e.g. constraint abort); nothing to roll back.
        }
        throw err;
      }
    });
  } finally {
    sqliteTxActive = null;
    release();
  }
}
