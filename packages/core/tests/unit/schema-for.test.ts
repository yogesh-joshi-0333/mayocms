import { describe, it, expect } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { schemaFor } from '../../src/server/db/client.js';
import * as sqliteSchema from '../../src/server/db/schema.js';

describe('schemaFor dialect table mapping', () => {
  it('maps every SQLite table to a defined PostgreSQL table with the same table name', () => {
    const pg = schemaFor({}); // no `.run` -> PostgreSQL dialect
    const sqlite = schemaFor({ run: () => undefined }); // `.run` -> SQLite dialect

    for (const [key, table] of Object.entries(sqliteSchema)) {
      if (!table || typeof table !== 'object') continue;
      // Skip non-table exports if any
      let sqlName: string;
      try {
        sqlName = getTableName(table as never);
      } catch {
        continue;
      }
      const pgTable = (pg as Record<string, unknown>)[key];
      const sqliteTable = (sqlite as Record<string, unknown>)[key];
      expect(sqliteTable, `sqlite.${key}`).toBe(table);
      expect(pgTable, `pg.${key} should be defined`).toBeDefined();
      expect(getTableName(pgTable as never), `pg.${key} table name`).toBe(sqlName);
    }
  });
});
