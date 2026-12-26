/**
 * @module services/payments/sequences.ts
 * @description Gapless number sequences (invoice, order and receipt numbers). A number is taken inside
 * the caller's transaction, so if that transaction rolls back the number is handed out again: no gaps,
 * no duplicates, however many requests run at once (the counter row is locked until commit).
 */

import type { DatabaseConnection } from '../../db/client.js';
import { sqlFor, type Sql } from '../schema/model-service.js';
import { ensurePaymentTables } from './tables.js';

const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/** Creates the counter (starting after `start`) when it does not exist. Call outside a transaction. */
export async function ensureSequence(conn: DatabaseConnection, name: string, start = 0): Promise<void> {
  if (!NAME.test(name)) throw new Error(`Invalid sequence name "${name}".`);
  await ensurePaymentTables(conn);
  const sql = sqlFor(conn);
  const [row] = await sql.all('SELECT value FROM mayo_sequences WHERE id = ?', [name]);
  if (row) return;
  // Two requests may both get here: the second insert fails on the primary key, which is fine.
  await sql.run('INSERT INTO mayo_sequences (id, value) VALUES (?, ?)', [name, start]).catch(() => undefined);
}

/**
 * Next number of a sequence. `tx` must be the transaction that also stores the document carrying the
 * number. The sequence has to exist ({@link ensureSequence}).
 */
export async function nextSequenceNumber(tx: Sql, name: string): Promise<number> {
  await tx.run('UPDATE mayo_sequences SET value = value + 1 WHERE id = ?', [name]);
  const [row] = await tx.all('SELECT value FROM mayo_sequences WHERE id = ?', [name]);
  if (!row) throw new Error(`Sequence "${name}" does not exist.`);
  return Number(row.value);
}

/** "INV-000042" style number. */
export function formatSequenceNumber(prefix: string, n: number, width = 6): string {
  return `${prefix}${String(n).padStart(width, '0')}`;
}
