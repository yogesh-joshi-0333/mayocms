import { describe, it, expect, afterAll } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { runMigrations } from '../../src/server/db/migrate.js';

// G16 "migration keeps data": for every SQLite migration, build the schema up to the one before it,
// put a row in every table, apply the rest, and check every row is still there.
const SOURCE = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');
const journal = JSON.parse(readFileSync(join(SOURCE, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] };
const work = mkdtempSync(join(tmpdir(), 'mayo-migrate-data-'));

afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function userTables(sqlite: Database.Database): string[] {
  return (
    sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' AND sql NOT LIKE 'CREATE VIRTUAL%'")
      .all() as Array<{ name: string }>
  )
    .map((r) => r.name)
    .filter((name) => !/_fts(_|$)/.test(name));
}

/** Inserts one row with every column filled; returns the tables that accepted it (CHECK constraints may refuse some). */
function seedEveryTable(sqlite: Database.Database, tag: string): Map<string, string> {
  const seeded = new Map<string, string>();
  sqlite.pragma('foreign_keys = OFF');
  for (const table of userTables(sqlite)) {
    const cols = sqlite.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; type: string; pk: number }>;
    const marker = `${tag}-${table}`;
    const values = cols.map((c) => {
      // posts.parent_id is a real foreign key (0032): a placeholder parent is orphan data the
      // key exists to refuse, so seed it null like a real top-level post.
      if (table === 'posts' && c.name === 'parent_id') return null;
      if (/INT/i.test(c.type)) return c.pk ? null : 0;
      if (/REAL|NUM|FLOAT|DOUBLE/i.test(c.type)) return 0;
      return `${marker}-${c.name}`;
    });
    try {
      sqlite
        .prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c.name}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        .run(...values);
      seeded.set(table, marker);
    } catch {
      // A CHECK or enum constraint refused the placeholder values; the other tables still prove the point.
    }
  }
  sqlite.pragma('foreign_keys = ON');
  return seeded;
}

function rowsWithMarker(sqlite: Database.Database, table: string, marker: string): number {
  const cols = (sqlite.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; type: string }>).filter((c) => !/INT|REAL|NUM|FLOAT|DOUBLE/i.test(c.type));
  if (cols.length === 0) return (sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
  const where = cols.map((c) => `"${c.name}" LIKE ?`).join(' OR ');
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`).get(...cols.map(() => `${marker}-%`)) as { n: number }).n;
}

describe('SQLite migrations keep existing data (G16)', () => {
  const total = journal.entries.length;
  for (let applied = 1; applied < total; applied++) {
    it(`data written after migration ${applied} of ${total} survives the remaining migrations`, () => {
      const partial = join(work, `partial-${applied}`);
      cpSync(SOURCE, partial, { recursive: true });
      writeFileSync(join(partial, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, applied) }));

      const sqlite = new Database(join(work, `db-${applied}.sqlite`));
      const db = drizzle(sqlite) as unknown as Parameters<typeof runMigrations>[0];
      runMigrations(db, partial);
      const seeded = seedEveryTable(sqlite, `m${applied}`);
      expect(seeded.has('users') || applied === 0).toBe(true);

      runMigrations(db, SOURCE);
      for (const [table, marker] of seeded) {
        const stillThere = userTables(sqlite).includes(table) ? rowsWithMarker(sqlite, table, marker) : -1;
        expect(stillThere, `row in ${table} after migrating from ${applied}`).toBe(1);
      }
      sqlite.close();
    });
  }
});
