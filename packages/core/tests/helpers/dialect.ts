import { describe, it } from 'vitest';
import { detectDatabaseDialect, getDatabase } from '../../src/server/db/client.js';

/** The engine this test run targets (`npm test`: sqlite, `npm run test:postgres` / `test:mysql`). */
export const testDialect = detectDatabaseDialect();
export const onSqlite = testDialect === 'sqlite';

/** For tests of SQLite-only internals; put the reason in a comment on the line above. */
export const itSqliteOnly = it.skipIf(!onSqlite);
export const describeSqliteOnly = describe.skipIf(!onSqlite);

/**
 * Raw SQL on the app's database, whatever the engine (`?` placeholders; plain unquoted identifiers).
 * Returns the rows of a SELECT, an empty array otherwise.
 */
export async function rawQuery(text: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  const conn = getDatabase();
  if (conn.sqlite) {
    const stmt = conn.sqlite.prepare(text);
    if (stmt.reader) return stmt.all(...params) as Array<Record<string, unknown>>;
    stmt.run(...params);
    return [];
  }
  if (conn.mysql) {
    const [rows] = await conn.mysql.pool.query(text, params);
    return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  }
  let n = 0;
  return (await conn.postgres!.pool.query(text.replace(/\?/g, () => `$${++n}`), params)).rows;
}
