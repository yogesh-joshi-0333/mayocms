import { describe, it, expect } from 'vitest';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { schemaFor } from '../../src/server/db/client.js';
import * as sqliteSchema from '../../src/server/db/schema.js';

describe('schemaFor dialect table mapping', () => {
  it('maps every SQLite table and column to a matching PostgreSQL table', () => {
    const pg = schemaFor({}); // no `.run` -> PostgreSQL dialect
    const sqlite = schemaFor({ run: () => undefined }); // `.run` -> SQLite dialect

    const mismatches: string[] = [];

    for (const [key, table] of Object.entries(sqliteSchema)) {
      if (!table || typeof table !== 'object') continue;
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

      const sqliteCols = getTableColumns(table as never);
      const pgCols = getTableColumns(pgTable as never);
      for (const [colKey, colDef] of Object.entries(sqliteCols)) {
        if (!(colKey in pgCols)) {
          mismatches.push(`${key}.${colKey} (sql: ${(colDef as { name: string }).name}) missing in pg-schema`);
        }
      }
    }

    expect(mismatches).toEqual([]);
  });
});
