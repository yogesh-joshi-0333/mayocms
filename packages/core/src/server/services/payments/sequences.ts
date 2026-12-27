/**
 * @module services/payments/sequences.ts
 * @description Gapless number sequences (invoice, order and receipt numbers). A number is taken inside
 * the caller's transaction, so if that transaction rolls back the number is handed out again: no gaps,
 * no duplicates, however many requests run at once (the counter row is locked until commit).
 */

import type { DatabaseConnection } from '../../db/client.js';
import { inTransaction, sqlFor, type Sql } from '../schema/model-service.js';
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

/**
 * Number of one document of a plugin (an order, an invoice). The first call with a key takes the next number of
 * the plugin's own sequence and stores it with the key; every later call with that key returns the same number.
 * A plugin that stores its document after the call and tries again after a failure gets its number back, so no
 * number is lost. Plugins cannot touch each other's sequences.
 */
export async function numberFor(conn: DatabaseConnection, plugin: string, name: string, key: string): Promise<number> {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) throw new Error(`Invalid sequence name "${name}".`);
  if (typeof key !== 'string' || key.length < 1 || key.length > 128) throw new Error('The key must be 1 to 128 characters.');
  const seq = `${plugin}.${name}`;
  await ensureSequence(conn, seq);
  return inTransaction(conn, async (tx) => {
    // The counter row is locked first, so two calls for one key cannot both take a number.
    await tx.run('UPDATE mayo_sequences SET value = value WHERE id = ?', [seq]);
    const [have] = await tx.all('SELECT number FROM mayo_sequence_numbers WHERE seq = ? AND doc_key = ?', [seq, key]);
    if (have) return Number(have.number);
    const n = await nextSequenceNumber(tx, seq);
    await tx.run('INSERT INTO mayo_sequence_numbers (seq, doc_key, number, created_at) VALUES (?, ?, ?, ?)', [seq, key, n, new Date().toISOString()]);
    return n;
  });
}
