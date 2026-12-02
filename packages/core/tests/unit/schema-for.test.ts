import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { schemaFor } from '../../src/server/db/client.js';
import * as sqliteSchema from '../../src/server/db/schema.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';

describe('schemaFor dialect table mapping', () => {
  it('maps every SQLite table and column to a matching PostgreSQL table', () => {
    const pg = schemaFor({}); // no `.run` -> PostgreSQL dialect
    const sqlite = schemaFor({ run: () => undefined }); // `.run` -> SQLite dialect

    const snap0 = JSON.parse(
      readFileSync(join(PACKAGE_DIR, 'src', 'server', 'db', 'pg-migrations', 'meta', '0000_snapshot.json'), 'utf8')
    ) as { tables: Record<string, { columns: Record<string, unknown> }> };
    // Every hand-written PostgreSQL migration after the 0000 snapshot.
    const pgDir = join(PACKAGE_DIR, 'src', 'server', 'db', 'pg-migrations');
    const mig1 = readdirSync(pgDir)
      .filter((f) => f.endsWith('.sql') && !f.startsWith('0000_'))
      .map((f) => readFileSync(join(pgDir, f), 'utf8'))
      .join('\n');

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
      const snapCols = snap0.tables[`public.${sqlName}`]?.columns ?? {};

      for (const [colKey, colDef] of Object.entries(sqliteCols)) {
        const colSqlName = (colDef as { name: string }).name;
        if (!(colKey in pgCols)) {
          mismatches.push(`${key}.${colKey} (sql: ${colSqlName}) missing in pg-schema`);
        } else {
          const inSnap0 = colSqlName in snapCols;
          const inMig1 =
            mig1.includes(`"${sqlName}" ADD COLUMN "${colSqlName}"`) ||
            (mig1.includes(`"${sqlName}" RENAME COLUMN`) && mig1.includes(`TO "${colSqlName}"`)) ||
            (mig1.includes(`CREATE TABLE IF NOT EXISTS "${sqlName}"`) && mig1.includes(`"${colSqlName}"`));
          if (!inSnap0 && !inMig1) {
            mismatches.push(`${sqlName}.${colSqlName} missing in pg-migrations`);
          }
        }
      }
    }

    expect(mismatches).toEqual([]);
  });
});
