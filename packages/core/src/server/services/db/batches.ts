/**
 * @module services/db/batches.ts
 * @description Reading a whole database a batch of rows at a time, on one snapshot. Used by logical backups
 * and db:switch, so a large site is never held in memory.
 */

import { getTableColumns, sql as dsql } from 'drizzle-orm';
import type { DatabaseConnection } from '../../db/client.js';
import { execTransaction } from '../../db/async-adapter.js';

type Row = Record<string, unknown>;
/** Rows read from the database and written per line. */
export const BATCH = 500;

type Paged = PromiseLike<Row[]> & { all: () => Row[] };
export type LooseDb = {
  select: () => { from: (table: unknown) => { orderBy: (...by: unknown[]) => { limit: (n: number) => { offset: (n: number) => Paged } } } };
  insert: (table: unknown) => { values: (rows: unknown[]) => { toSQL: () => { sql: string; params: unknown[] } } };
  delete: (table: unknown) => { toSQL: () => { sql: string; params: unknown[] } };
};
/**
 * Runs `fn` on one consistent snapshot: a read-only REPEATABLE READ transaction on PostgreSQL/MySQL,
 * a transaction on SQLite. `raw` runs a parameterless SELECT in it.
 */
export async function snapshot<T>(conn: DatabaseConnection, fn: (db: LooseDb, raw: (text: string) => Promise<Row[]>) => Promise<T>): Promise<T> {
  if (conn.sqlite) {
    const sqlite = conn.sqlite;
    return execTransaction(conn.db, (tx) => fn(tx as unknown as LooseDb, async (text) => sqlite.prepare(text).all() as Row[]));
  }
  const config = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
  if (conn.mysql) {
    return conn.mysql.db.transaction(
      (tx) => fn(tx as unknown as LooseDb, async (text) => ((await tx.execute(dsql.raw(text))) as unknown as [Row[]])[0]),
      config
    );
  }
  return conn.postgres!.db.transaction((tx) => fn(tx as unknown as LooseDb, async (text) => (await tx.execute(dsql.raw(text))).rows as Row[]), config);
}

/** A stable order for reading in batches: the primary key, or every column of an id-pair table. */
export function keyColumns(table: unknown): unknown[] {
  const columns = Object.values(getTableColumns(table as Parameters<typeof getTableColumns>[0]));
  const primary = columns.filter((c) => c.primary);
  return primary.length ? primary : columns;
}
export const runtimeKey = (table: string, joins: Set<string>) =>
  joins.has(table) ? ['source_id', 'target_id'] : table === 'mayo_models' ? ['slug'] : table === 'mayo_ai_settings' ? ['name'] : table === 'mayo_payment_charges' || table === 'mayo_payment_unmatched' ? ['payment_intent'] : table === 'mayo_sequence_numbers' ? ['seq', 'doc_key'] : ['id'];

export async function eachBatch(read: (offset: number) => Promise<Row[]>, use: (rows: Row[]) => Promise<void>): Promise<void> {
  for (let offset = 0; ; offset += BATCH) {
    const rows = await read(offset);
    if (rows.length > 0) await use(rows);
    if (rows.length < BATCH) return;
  }
}
