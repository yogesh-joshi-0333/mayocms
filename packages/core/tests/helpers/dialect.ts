import { describe, it } from 'vitest';
import { detectDatabaseDialect } from '../../src/server/db/client.js';

/** The engine this test run targets (`npm test`: sqlite, `npm run test:postgres` / `test:mysql`). */
export const testDialect = detectDatabaseDialect();
export const onSqlite = testDialect === 'sqlite';

/** For tests of SQLite-only internals; put the reason in a comment on the line above. */
export const itSqliteOnly = it.skipIf(!onSqlite);
export const describeSqliteOnly = describe.skipIf(!onSqlite);
