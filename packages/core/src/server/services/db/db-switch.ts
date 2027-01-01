/**
 * @module services/db/db-switch.ts
 * @description `mayo db:switch`: copies every Mayo table from the current database to another
 * engine (SQLite, PostgreSQL, MySQL) table by table through the Drizzle schemas of both dialects,
 * then checks that the row counts match. The caller updates `.env` only after this succeeds.
 */

import { existsSync } from 'node:fs';
import { count } from 'drizzle-orm';
import {
  createDatabase,
  createServerDatabase,
  schemaFor,
  TABLE_KEYS,
  type DatabaseConnection,
  type DatabaseDialect,
  type ServerDialect,
} from '../../db/client.js';
import { runDialectMigrations } from '../../db/migrate.js';
import { explainDatabaseError } from '../../db/database-url.js';
import { execAll, execRun } from '../../db/async-adapter.js';
import { ensureFtsIndex } from '../content/search-service.js';
import { ensureRoutesTable } from '../routes/no-code-routes.js';
import { ensurePaymentTables, PAYMENT_TABLES } from '../payments/tables.js';
import { AI_TABLES, ensureAiTables } from '../ai/tables.js';
import { dialectDdl, hasColumn, joinTableName, listModels, planModelChange, sqlFor, tableName, type ModelDefinition, type Sql } from '../schema/model-service.js';
import { BATCH, eachBatch, keyColumns, runtimeKey, snapshot } from './batches.js';

export type SwitchTarget = { client: 'sqlite'; path: string } | { client: ServerDialect; url: string };

// Drizzle's per-dialect builder types don't unify; the copy only needs these calls.
type LooseDb = {
  select: (fields?: unknown) => { from: (table: unknown) => PromiseLike<Array<Record<string, unknown>>> & { all: () => Array<Record<string, unknown>> } };
  insert: (table: unknown) => { values: (rows: unknown[]) => PromiseLike<unknown> & { run: () => unknown } };
  delete: (table: unknown) => PromiseLike<unknown> & { run: () => unknown };
};

const CHUNK = 200;

/**
 * Rows ready to insert into another engine. PostgreSQL declares
 * `media_assets.variants_json` and `plugins.config_json` NOT NULL with no
 * default while SQLite and MySQL allow NULL, so a NULL there is copied as
 * '{}' (what the media and plugin code writes for "none") instead of failing
 * the whole copy. Used by db:switch and by logical backup restore.
 */
const NOT_NULL_JSON: Record<string, string> = { mediaAssets: 'variantsJson', plugins: 'configJson' };
export function rowsForTarget<T extends Record<string, unknown>>(key: string, rows: T[]): T[] {
  const column = NOT_NULL_JSON[key];
  if (!column) return rows;
  return rows.map((row) => (row[column] === null || row[column] === undefined ? { ...row, [column]: '{}' } : row));
}

async function countRows(db: LooseDb, table: unknown): Promise<number> {
  const rows = await execAll(db.select({ n: count() }).from(table));
  return Number(rows[0]?.n ?? 0);
}

export interface SwitchPlan {
  /** Rows that would be copied, per table of the source. */
  counts: Record<string, number>;
  /** The target already holds Mayo data (db:switch would stop without --force). */
  targetHasData: boolean;
}

/**
 * `db:switch --dry-run`: connects to the target and counts what would be copied. Writes nothing:
 * no migrations on the target, no new SQLite file, no `.env` change. Errors never repeat the address.
 */
export async function planSwitch(source: DatabaseConnection, target: SwitchTarget): Promise<SwitchPlan> {
  if (source.dialect === target.client) {
    throw new Error(`The site already uses ${target.client}. db:switch moves data between SQLite, PostgreSQL and MySQL.`);
  }
  const src = source.db as unknown as LooseDb;
  const srcTables = schemaFor(source.db) as unknown as Record<string, unknown>;
  const counts: Record<string, number> = {};
  for (const key of TABLE_KEYS) counts[key] = await countRows(src, srcTables[key]);

  if (target.client === 'sqlite' && !existsSync(target.path)) return { counts, targetHasData: false };
  let dest: DatabaseConnection | undefined;
  try {
    dest = target.client === 'sqlite' ? createDatabase(target.path) : createServerDatabase(target.client, target.url);
    await sqlFor(dest).all('SELECT 1 AS ok');
  } catch (err) {
    try {
      await dest?.close();
    } catch {
      // Closing a half-open connection may fail; the real error is reported below.
    }
    throw new Error(`Dry run: cannot reach the target database. ${explainDatabaseError(err)}`);
  }
  try {
    const dst = dest.db as unknown as LooseDb;
    const dstTables = schemaFor(dest.db) as unknown as Record<string, unknown>;
    let targetHasData = false;
    for (const key of ['users', 'posts', 'siteSettings']) {
      try {
        if ((await countRows(dst, dstTables[key])) > 0) targetHasData = true;
      } catch {
        // The table does not exist yet: the target is empty.
      }
    }
    return { counts, targetHasData };
  } finally {
    await dest.close();
  }
}

/** Copies all Mayo data from `source` into `target`; returns row counts per table. */
export async function switchDatabase(
  source: DatabaseConnection,
  target: SwitchTarget,
  options: { force?: boolean } = {}
): Promise<Record<string, number>> {
  if (source.dialect === target.client) {
    throw new Error(`The site already uses ${target.client}. db:switch moves data between SQLite, PostgreSQL and MySQL.`);
  }

  const dest: DatabaseConnection =
    target.client === 'sqlite' ? createDatabase(target.path) : createServerDatabase(target.client, target.url);

  try {
    await runDialectMigrations(dest);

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
    // One snapshot of the source, so a row cannot slip between two batches while the site is being used.
    await snapshot(source, async (from) => {
      for (const key of TABLE_KEYS) {
        const order = keyColumns(srcTables[key]);
        let read = 0;
        await eachBatch(
          (offset) => execAll(from.select().from(srcTables[key]).orderBy(...order).limit(BATCH).offset(offset)),
          async (rows) => {
            read += rows.length;
            for (let i = 0; i < rows.length; i += CHUNK) await execRun(dst.insert(dstTables[key]).values(rowsForTarget(key, rows.slice(i, i + CHUNK))));
          }
        );
        const copied = await countRows(dst, dstTables[key]);
        if (copied !== read) throw new Error(`Copy check failed for ${key}: ${read} rows in the source, ${copied} in the target.`);
        counts[key] = copied;
      }
    });
    Object.assign(counts, await copyRuntimeTables(source, dest));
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

const isRelation = (f: ModelDefinition['fields'][number]) => f.type === 'belongsTo' || f.type === 'manyToMany';

async function copyRuntimeTables(source: DatabaseConnection, dest: DatabaseConnection): Promise<Record<string, number>> {
  const models = await listModels(source); // also creates the bookkeeping tables when missing
  await ensureRoutesTable(source);
  await ensureRoutesTable(dest);
  await ensurePaymentTables(source);
  await ensurePaymentTables(dest);
  await ensureAiTables(source);
  await ensureAiTables(dest);
  const srcQuote = dialectDdl(source.dialect).quote;
  const src = sqlFor(source);
  const joins = new Set(models.flatMap((m) => modelTablesOf(m).slice(0, -1)));
  const rows = async function* (table: string) {
    const order = runtimeKey(table, joins).map(srcQuote).join(', ');
    for (let offset = 0; ; offset += BATCH) {
      const batch = await src.all(`SELECT * FROM ${srcQuote(table)} ORDER BY ${order} LIMIT ${BATCH} OFFSET ${offset}`);
      if (batch.length > 0) yield batch;
      if (batch.length < BATCH) return;
    }
  };
  return writeRuntimeTables({ models, rows }, sqlFor(dest), dest.dialect, await listModels(dest));
}

/** Rows of the runtime tables, from a live database or a logical backup. */
export interface RuntimeTablesSource {
  /** The definitions stored in the source's `mayo_models`. */
  models: ModelDefinition[];
  /** A table's rows in batches; may be asked for the same table twice. */
  rows(table: string): AsyncIterable<Array<Record<string, unknown>>>;
  /** False when the source predates a bookkeeping table (an older backup): the target's rows are kept. */
  has?(table: string): boolean;
}

/** Runtime tables in the order they are written (also the tables a logical backup holds besides the core ones). */
export const BOOKKEEPING_TABLES = ['mayo_models', 'mayo_model_changes', 'mayo_routes', ...PAYMENT_TABLES, ...AI_TABLES];
export const modelTablesOf = (m: ModelDefinition) => [...m.fields.filter((f) => f.type === 'manyToMany').map((f) => joinTableName(m.slug, f.name)), tableName(m.slug)];

/**
 * Replaces the tables Mayo creates at runtime rather than through migrations: Model Builder
 * (`mayo_models`, `mayo_model_changes`, every `m_<slug>` table and join table) and no-code
 * routes (`mayo_routes`), payments and AI (proposals, settings, audit). The target's model tables (`destModels`) are dropped; the source's are
 * created through the target dialect's model DDL: first without relation fields, then the rows,
 * then the relation columns and join tables are added and filled, so foreign keys between models
 * (even circular ones) never block the copy. Used by db:switch and by logical backup restore.
 */
export async function writeRuntimeTables(
  source: RuntimeTablesSource,
  dst: Sql,
  dialect: DatabaseDialect,
  destModels: ModelDefinition[]
): Promise<Record<string, number>> {
  const { models } = source;
  const { quote, bool } = dialectDdl(dialect);

  // --force: drop the target's own model tables. Retried because foreign keys between them fix no drop order.
  // PostgreSQL: CASCADE drops the foreign keys of other model tables (a failed statement would end a restore's transaction).
  let left = destModels.flatMap(modelTablesOf);
  for (let pass = 0; left.length > 0 && pass < 10; pass++) {
    const failed: string[] = [];
    for (const t of left) await dst.run(`DROP TABLE IF EXISTS ${quote(t)}${dialect === 'postgres' ? ' CASCADE' : ''}`).catch(() => failed.push(t));
    left = failed;
  }
  if (left.length > 0) throw new Error(`Could not remove the target's old model tables: ${left.join(', ')}`);

  const counts: Record<string, number> = {};
  const verify = async (table: string, expected: number) => {
    const [row] = await dst.all(`SELECT COUNT(*) AS n FROM ${quote(table)}`);
    const copied = Number(row?.n ?? 0);
    if (copied !== expected) throw new Error(`Copy check failed for ${table}: ${expected} rows in the source, ${copied} in the target.`);
    counts[table] = copied;
  };
  const copyAll = async (table: string) => {
    if (source.has && !source.has(table)) return;
    await dst.run(`DELETE FROM ${quote(table)}`);
    let expected = 0;
    for await (const rows of source.rows(table)) {
      expected += rows.length;
      for (const row of rows) {
        const cols = Object.keys(row);
        await dst.run(`INSERT INTO ${quote(table)} (${cols.map(quote).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, Object.values(row));
      }
    }
    await verify(table, expected);
  };

  for (const table of BOOKKEEPING_TABLES) await copyAll(table);

  const bare = (m: ModelDefinition): ModelDefinition => ({ ...m, fields: m.fields.filter((f) => !isRelation(f)) });
  for (const m of models) for (const statement of planModelChange(null, bare(m), dialect).statements) await dst.run(statement);

  // shortcut: one INSERT/UPDATE per row; fine for typical model sizes, batch it if sites grow to millions of rows.
  const inserted = new Map<string, number>();
  for (const m of models) {
    inserted.set(m.slug, 0);
    const scalar = bare(m).fields.filter(hasColumn);
    const status = [...(m.publishable ? ['status'] : []), ...(m.ownerOnly ? ['owner_id'] : [])];
    const cols = ['id', 'created_at', 'updated_at', ...status, ...scalar.map((f) => f.name)];
    for await (const rows of source.rows(tableName(m.slug))) {
      inserted.set(m.slug, inserted.get(m.slug)! + rows.length);
      for (const row of rows) {
        const values = [
          row.id,
          row.created_at,
          row.updated_at,
          ...status.map((c) => row[c]),
          ...scalar.map((f) => {
            const v = row[f.name];
            // Booleans come back as 0/1, true/false or 't' depending on the source engine.
            return f.type === 'boolean' && v !== null && v !== undefined ? bool(v === true || v === 1 || v === '1' || v === 't') : v;
          }),
        ];
        await dst.run(`INSERT INTO ${quote(tableName(m.slug))} (${cols.map(quote).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, values);
      }
    }
  }

  for (const m of models) for (const statement of planModelChange(bare(m), m, dialect).statements) await dst.run(statement);

  for (const m of models) {
    const belongsTo = m.fields.filter((f) => f.type === 'belongsTo');
    if (belongsTo.length > 0) for await (const rows of source.rows(tableName(m.slug))) for (const row of rows) {
      const set = belongsTo.filter((f) => row[f.name] !== null && row[f.name] !== undefined);
      if (set.length === 0) continue;
      await dst.run(`UPDATE ${quote(tableName(m.slug))} SET ${set.map((f) => `${quote(f.name)} = ?`).join(', ')} WHERE ${quote('id')} = ?`, [
        ...set.map((f) => row[f.name]),
        row.id,
      ]);
    }
    for (const f of m.fields.filter((x) => x.type === 'manyToMany')) {
      const join = joinTableName(m.slug, f.name);
      let expected = 0;
      for await (const links of source.rows(join)) {
        expected += links.length;
        for (const l of links) await dst.run(`INSERT INTO ${quote(join)} (source_id, target_id) VALUES (?, ?)`, [l.source_id, l.target_id]);
      }
      await verify(join, expected);
    }
    await verify(tableName(m.slug), inserted.get(m.slug)!);
  }
  return counts;
}
