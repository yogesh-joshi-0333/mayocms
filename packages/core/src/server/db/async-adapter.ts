/**
 * @module db/async-adapter.ts
 * @description Dialect-neutral async database execution helpers.
 * Bridges synchronous better-sqlite3 Drizzle queries (`.get()`, `.all()`, `.run()`)
 * and asynchronous node-postgres Drizzle queries (Promise/thenable) behind a single
 * `await`-able interface so services can be migrated incrementally to async-safe code.
 */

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
