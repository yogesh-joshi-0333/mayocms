import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { dialectOf, schemaFor, TABLE_KEYS } from '../../src/server/db/client.js';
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
            ((mig1.includes(`CREATE TABLE IF NOT EXISTS "${sqlName}"`) || mig1.includes(`CREATE TABLE "${sqlName}"`)) && mig1.includes(`"${colSqlName}"`));
          if (!inSnap0 && !inMig1) {
            mismatches.push(`${sqlName}.${colSqlName} missing in pg-migrations`);
          }
        }
      }
    }

    expect(mismatches).toEqual([]);
  });

  it('maps every SQLite table and column to a matching MySQL table created by mysql-migrations', () => {
    const fakeMysqlDb = { dialect: new MySqlDialect() };
    expect(dialectOf(fakeMysqlDb)).toBe('mysql');
    expect(dialectOf({})).toBe('postgres');
    expect(dialectOf({ run: () => undefined })).toBe('sqlite');
    const mysql = schemaFor(fakeMysqlDb) as Record<string, unknown>;

    const myDir = join(PACKAGE_DIR, 'src', 'server', 'db', 'mysql-migrations');
    const migrationSql = readdirSync(myDir)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => readFileSync(join(myDir, f), 'utf8'))
      .join('\n');
    // `CREATE TABLE \`name\` (...)` blocks from the hand-written MySQL migrations.
    const created = new Map(
      [...migrationSql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?`([a-z_]+)` \(([^;]*?)\n\)(?: ENGINE=InnoDB DEFAULT CHARSET=utf8mb4)?;/g)].map((m) => [m[1]!, m[2]!])
    );

    // Columns added later by `ALTER TABLE \`t\` ADD \`c\` ...` count as part of the table.
    for (const m of migrationSql.matchAll(/ALTER TABLE `([a-z_]+)` ADD(?: COLUMN)? `([a-z_]+)` /g)) {
      created.set(m[1]!, `${created.get(m[1]!) ?? ''}\n  \`${m[2]!}\` `);
    }

    const mismatches: string[] = [];
    for (const key of TABLE_KEYS) {
      const sqliteTable = (sqliteSchema as Record<string, unknown>)[key];
      const myTable = mysql[key];
      const sqlName = getTableName(sqliteTable as never);
      expect(myTable, `mysql.${key}`).toBeDefined();
      expect(getTableName(myTable as never), `mysql.${key} table name`).toBe(sqlName);
      const body = created.get(sqlName) ?? '';
      if (!body) mismatches.push(`${sqlName} not created in mysql-migrations`);
      const myCols = getTableColumns(myTable as never);
      for (const [colKey, colDef] of Object.entries(getTableColumns(sqliteTable as never))) {
        const colSqlName = (colDef as { name: string }).name;
        if (!(colKey in myCols)) mismatches.push(`${key}.${colKey} missing in mysql-schema`);
        else if ((myCols[colKey] as { name: string }).name !== colSqlName) mismatches.push(`${key}.${colKey} has another SQL name`);
        if (body && !body.includes(`\`${colSqlName}\` `)) mismatches.push(`${sqlName}.${colSqlName} missing in mysql-migrations`);
      }
    }
    // Every SQLite table is copied by db:switch.
    for (const [key, table] of Object.entries(sqliteSchema)) {
      try {
        getTableName(table as never);
      } catch {
        continue;
      }
      if (!TABLE_KEYS.includes(key as never)) mismatches.push(`${key} missing from TABLE_KEYS`);
    }
    expect(mismatches).toEqual([]);
    // Regression: mayo_model_snapshots was created by migrations/runtime but
    // missing from the schemas, so db:switch and logical backups dropped it.
    expect(TABLE_KEYS).toContain('modelSnapshots');
    expect(getTableName(sqliteSchema.modelSnapshots as never)).toBe('mayo_model_snapshots');
    expect(migrationSql).toContain('CREATE FULLTEXT INDEX `ft_posts_title_excerpt` ON `posts` (`title`,`excerpt`)');
  });
});
