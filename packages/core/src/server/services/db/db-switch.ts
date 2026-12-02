/**
 * @module services/db/db-switch.ts
 * @description `mayo db:switch`: copies every Mayo table from the current database to another
 * engine (SQLite <-> PostgreSQL) table by table through the Drizzle schemas of both dialects,
 * then checks that the row counts match. The caller updates `.env` only after this succeeds.
 */

import { count } from 'drizzle-orm';
import { createDatabase, schemaFor, TABLE_KEYS, type DatabaseConnection } from '../../db/client.js';
import { runMigrations, runPostgresMigrations } from '../../db/migrate.js';
import { createPostgresDatabase } from '../../db/postgres-client.js';
import { execAll, execRun } from '../../db/async-adapter.js';
import { ensureFtsIndex } from '../content/search-service.js';

export type SwitchTarget = { client: 'sqlite'; path: string } | { client: 'postgres'; url: string };

// Drizzle's per-dialect builder types don't unify; the copy only needs these calls.
type LooseDb = {
  select: (fields?: unknown) => { from: (table: unknown) => PromiseLike<Array<Record<string, unknown>>> & { all: () => Array<Record<string, unknown>> } };
  insert: (table: unknown) => { values: (rows: unknown[]) => PromiseLike<unknown> & { run: () => unknown } };
  delete: (table: unknown) => PromiseLike<unknown> & { run: () => unknown };
};

const CHUNK = 200;

async function countRows(db: LooseDb, table: unknown): Promise<number> {
  const rows = await execAll(db.select({ n: count() }).from(table));
  return Number(rows[0]?.n ?? 0);
}

/** Copies all Mayo data from `source` into `target`; returns row counts per table. */
export async function switchDatabase(
  source: DatabaseConnection,
  target: SwitchTarget,
  options: { force?: boolean } = {}
): Promise<Record<string, number>> {
  if (source.dialect === target.client) {
    throw new Error(`The site already uses ${target.client}. db:switch moves data between SQLite and PostgreSQL.`);
  }

  const dest: DatabaseConnection =
    target.client === 'sqlite'
      ? createDatabase(target.path)
      : (() => {
          const postgres = createPostgresDatabase(target.url);
          return { db: postgres.db as unknown as DatabaseConnection['db'], dialect: 'postgres' as const, postgres, close: () => postgres.close() };
        })();

  try {
    if (dest.sqlite) runMigrations(dest.db);
    else await runPostgresMigrations(dest.postgres!.db);

    const src = source.db as unknown as LooseDb;
    const dst = dest.db as unknown as LooseDb;
    const srcTables = schemaFor(source.db) as unknown as Record<string, unknown>;
    const dstTables = schemaFor(dest.db) as unknown as Record<string, unknown>;

    if (!options.force) {
      for (const key of ['users', 'posts', 'siteSettings']) {
        if ((await countRows(dst, dstTables[key])) > 0) {
          throw new Error('The target database already has Mayo data. Use --force to replace it.');
        }
      }
    }

    // Children first when clearing (migration seed rows included), parents first when copying.
    dest.sqlite?.pragma('foreign_keys = OFF');
    for (const key of [...TABLE_KEYS].reverse()) await execRun(dst.delete(dstTables[key]));
    if (dest.sqlite) dest.sqlite.exec('DROP TABLE IF EXISTS posts_fts');

    const counts: Record<string, number> = {};
    for (const key of TABLE_KEYS) {
      const rows = await execAll(src.select().from(srcTables[key]));
      for (let i = 0; i < rows.length; i += CHUNK) {
        await execRun(dst.insert(dstTables[key]).values(rows.slice(i, i + CHUNK)));
      }
      const copied = await countRows(dst, dstTables[key]);
      if (copied !== rows.length) {
        throw new Error(`Copy check failed for ${key}: ${rows.length} rows in the source, ${copied} in the target.`);
      }
      counts[key] = copied;
    }
    if (dest.sqlite) {
      dest.sqlite.pragma('foreign_keys = ON');
      const broken = dest.sqlite.pragma('foreign_key_check') as unknown[];
      if (broken.length > 0) throw new Error(`The copied data has ${broken.length} broken foreign key reference(s).`);
      ensureFtsIndex(dest.sqlite); // rebuilds the search index from the copied posts
    }
    return counts;
  } finally {
    await dest.close();
  }
}
