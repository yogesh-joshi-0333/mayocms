/**
 * @module services/db/logical-backup.ts
 * @description Portable logical backups (`*.json.gz` in data/backups) for any engine: every core table
 * (read through Drizzle, so values are engine-neutral), the Model Builder / no-code route bookkeeping
 * tables and every `m_*` model and join table, plus a manifest (dialect, migration count, row counts,
 * created_at, sha256). Restore replaces all of that data in the current database, of the same or another
 * engine, and checks the row counts. It runs in one transaction on SQLite and PostgreSQL; MySQL commits
 * schema changes on its own, so there a safety backup taken first is the way back.
 *
 * `createSiteBackup` / `restoreSiteBackup` are what the API, CLI, scheduler and Model Builder call:
 * SQLite sites keep their file copies (`*.db`), PostgreSQL and MySQL sites get logical backups.
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { getTableName, sql as dsql } from 'drizzle-orm';
import { schemaFor, TABLE_KEYS, type DatabaseConnection, type DatabaseDialect } from '../../db/client.js';
import * as sqliteSchema from '../../db/schema.js';
import { execAll, execTransaction } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { ensureFtsIndex } from '../content/search-service.js';
import { invalidateRedirectCache } from '../content/redirect-service.js';
import { ensureRoutesTable, invalidateNoCodeRoutes } from '../routes/no-code-routes.js';
import { ensurePaymentTables } from '../payments/tables.js';
import { dialectDdl, inTransaction, listModels, sqlFor, type ModelDefinition } from '../schema/model-service.js';
import {
  BackupError,
  createDatabaseBackup,
  getBackupsDir,
  pruneOldBackups,
  resolveBackupFilePath,
  restoreDatabaseBackup,
  type BackupInfo,
} from './backup-service.js';
import { BOOKKEEPING_TABLES, modelTablesOf, writeRuntimeTables } from './db-switch.js';

type Row = Record<string, unknown>;
const FORMAT = 'mayo-logical-backup';
const CHUNK = 200;

export interface LogicalBackupManifest {
  format: typeof FORMAT;
  formatVersion: 1;
  dialect: DatabaseDialect;
  /** Mayo migrations applied on the source (per engine). */
  schemaVersion: number;
  createdAt: string;
  /** Row count per table: core tables by their SQL name, then runtime tables. */
  tables: Record<string, number>;
  /** SHA-256 of `JSON.stringify(data)`. */
  sha256: string;
}
interface BackupData {
  /** Core tables by Drizzle key (dialect-neutral). */
  core: Record<string, Row[]>;
  /** Runtime tables (mayo_models, mayo_model_changes, mayo_routes, m_*) by SQL name, raw values. */
  runtime: Record<string, Row[]>;
}

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);
type LooseDb = {
  select: () => { from: (table: unknown) => PromiseLike<Row[]> & { all: () => Row[] } };
  insert: (table: unknown) => { values: (rows: unknown[]) => { toSQL: () => { sql: string; params: unknown[] } } };
  delete: (table: unknown) => { toSQL: () => { sql: string; params: unknown[] } };
};
const coreTables = (conn: DatabaseConnection) => schemaFor(conn.db) as unknown as Record<string, unknown>;

const MIGRATIONS_TABLE: Record<DatabaseDialect, string> = {
  sqlite: '__drizzle_migrations',
  postgres: 'drizzle.__drizzle_migrations',
  mysql: '__drizzle_migrations',
};

/**
 * Runs `fn` on one consistent snapshot: a read-only REPEATABLE READ transaction on PostgreSQL/MySQL,
 * a transaction on SQLite. `raw` runs a parameterless SELECT in it.
 */
async function snapshot<T>(conn: DatabaseConnection, fn: (db: LooseDb, raw: (text: string) => Promise<Row[]>) => Promise<T>): Promise<T> {
  if (conn.sqlite) {
    const sqlite = conn.sqlite;
    return execTransaction(conn.db, (tx) => fn(tx as unknown as LooseDb, async (text) => sqlite.prepare(text).all() as Row[]));
  }
  const config = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
  if (conn.mysql) {
    return conn.mysql.db.transaction(
      (tx) => fn(tx as unknown as LooseDb, async (text) => ((await tx.execute(dsql.raw(text))) as unknown as [Row[]])[0]),
      config
    );
  }
  return conn.postgres!.db.transaction((tx) => fn(tx as unknown as LooseDb, async (text) => (await tx.execute(dsql.raw(text))).rows as Row[]), config);
}

async function migrationCount(raw: (text: string) => Promise<Row[]>, dialect: DatabaseDialect): Promise<number> {
  const [row] = await raw(`SELECT COUNT(*) AS n FROM ${MIGRATIONS_TABLE[dialect]}`);
  return Number(row?.n ?? 0);
}

function backupFileName(prefix: string): string {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.json.gz`;
}

/** Writes a logical backup of the whole database; works on every engine. */
export async function createLogicalBackup(
  conn: DatabaseConnection,
  options: { backupsDir?: string; prefix?: string; maxRetained?: number } = {}
): Promise<BackupInfo> {
  const backupsDir = options.backupsDir ?? getBackupsDir();
  await listModels(conn); // creates the bookkeeping tables when missing
  await ensureRoutesTable(conn);
  await ensurePaymentTables(conn);
  const { quote } = dialectDdl(conn.dialect);
  const tables = coreTables(conn);

  const { data, schemaVersion } = await snapshot(conn, async (db, raw) => {
    const core: BackupData['core'] = {};
    for (const key of TABLE_KEYS) core[key] = await execAll(db.select().from(tables[key]));
    const runtime: BackupData['runtime'] = {};
    for (const table of BOOKKEEPING_TABLES) runtime[table] = await raw(`SELECT * FROM ${quote(table)}`);
    const models = runtime.mayo_models!.map((r) => JSON.parse(String(r.definition)) as ModelDefinition);
    for (const m of models) for (const table of modelTablesOf(m)) runtime[table] = await raw(`SELECT * FROM ${quote(table)}`);
    return { data: { core, runtime }, schemaVersion: await migrationCount(raw, conn.dialect) };
  });

  const body = JSON.stringify(data);
  const manifest: LogicalBackupManifest = {
    format: FORMAT,
    formatVersion: 1,
    dialect: conn.dialect,
    schemaVersion,
    createdAt: new Date().toISOString(),
    tables: Object.fromEntries([
      ...TABLE_KEYS.map((k) => [getTableName(tables[k] as Parameters<typeof getTableName>[0]), data.core[k]!.length]),
      ...Object.entries(data.runtime).map(([t, rows]) => [t, rows.length]),
    ]),
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  mkdirSync(backupsDir, { recursive: true });
  const fileName = backupFileName(options.prefix ?? 'mayo-backup');
  const path = resolveBackupFilePath(fileName, backupsDir);
  // The manifest comes first so it can be read without parsing the data.
  writeFileSync(path, await gzipAsync(Buffer.from(`{"manifest":${JSON.stringify(manifest)},"data":${body}}`, 'utf8')));
  if (options.maxRetained && options.maxRetained > 0) pruneOldBackups(backupsDir, options.maxRetained);
  const stats = statSync(path);
  return { fileName, sizeBytes: stats.size, createdAt: stats.mtime.toISOString() };
}

/** Reads and verifies a logical backup (gzip, JSON shape, sha256, row counts). */
export async function readLogicalBackup(path: string): Promise<{ manifest: LogicalBackupManifest; data: BackupData }> {
  if (!existsSync(path)) throw new BackupError('BACKUP_NOT_FOUND', 'Backup file not found.', 404);
  let parsed: { manifest?: LogicalBackupManifest; data?: BackupData };
  try {
    parsed = JSON.parse((await gunzipAsync(readFileSync(path))).toString('utf8')) as typeof parsed;
  } catch {
    throw new BackupError('BACKUP_CORRUPT', 'Backup file is not a readable gzip JSON backup.', 400);
  }
  const { manifest, data } = parsed;
  if (manifest?.format !== FORMAT || manifest.formatVersion !== 1 || !data || typeof data.core !== 'object' || typeof data.runtime !== 'object') {
    throw new BackupError('BACKUP_INVALID_SCHEMA', 'File is not a Mayo logical backup.', 400);
  }
  if (createHash('sha256').update(JSON.stringify(data)).digest('hex') !== manifest.sha256) {
    throw new BackupError('BACKUP_CORRUPT', 'Backup checksum does not match its manifest.', 400);
  }
  // Table names are the same on every engine.
  for (const key of TABLE_KEYS) {
    const rows = data.core[key];
    if (!Array.isArray(rows) || manifest.tables[getTableName(sqliteSchema[key] as Parameters<typeof getTableName>[0])] !== rows.length) {
      throw new BackupError('BACKUP_CORRUPT', `Row count of ${key} does not match the manifest.`, 400);
    }
  }
  for (const [table, rows] of Object.entries(data.runtime)) {
    if (!Array.isArray(rows) || manifest.tables[table] !== rows.length) throw new BackupError('BACKUP_CORRUPT', `Row count of ${table} does not match the manifest.`, 400);
  }
  return { manifest, data };
}

/** Replaces all Mayo data in `conn` with the backup's. Returns row counts per table. */
async function writeBackupData(conn: DatabaseConnection, data: BackupData): Promise<Record<string, number>> {
  await listModels(conn);
  await ensureRoutesTable(conn);
  await ensurePaymentTables(conn);
  const destModels = await listModels(conn);
  const tables = coreTables(conn);
  const db = conn.db as unknown as LooseDb;
  const { quote } = dialectDdl(conn.dialect);
  const models = (data.runtime.mayo_models ?? []).map((r) => JSON.parse(String(r.definition)) as ModelDefinition);

  return inTransaction(conn, async (sql) => {
    // Foreign keys are checked at commit (SQLite) or not during the load (MySQL); PostgreSQL: parents first.
    if (conn.sqlite) await sql.run('PRAGMA defer_foreign_keys = ON');
    if (conn.mysql) await sql.run('SET FOREIGN_KEY_CHECKS = 0');
    try {
      const counts: Record<string, number> = {};
      for (const key of [...TABLE_KEYS].reverse()) {
        const q = db.delete(tables[key]).toSQL();
        await sql.run(q.sql, q.params);
      }
      for (const key of TABLE_KEYS) {
        const rows = data.core[key] ?? [];
        for (let i = 0; i < rows.length; i += CHUNK) {
          const q = db.insert(tables[key]).values(rows.slice(i, i + CHUNK)).toSQL();
          await sql.run(q.sql, q.params);
        }
        const name = getTableName(tables[key] as Parameters<typeof getTableName>[0]);
        const [row] = await sql.all(`SELECT COUNT(*) AS n FROM ${quote(name)}`);
        if (Number(row?.n ?? 0) !== rows.length) throw new Error(`Restore check failed for ${name}: ${rows.length} rows in the backup, ${Number(row?.n ?? 0)} restored.`);
        counts[name] = rows.length;
      }
      const runtime = await writeRuntimeTables({ models, rows: async (t) => data.runtime[t] ?? [] }, sql, conn.dialect, destModels);
      return { ...counts, ...runtime };
    } finally {
      if (conn.mysql) await sql.run('SET FOREIGN_KEY_CHECKS = 1');
    }
  });
}

/** Restores a logical backup into the site's current database (any engine), after a safety backup. */
export async function restoreLogicalBackup(
  conn: DatabaseConnection,
  options: { fileName: string; backupsDir?: string }
): Promise<{ restoredFrom: string; safetyBackup: BackupInfo; tables: Record<string, number> }> {
  const backupsDir = options.backupsDir ?? getBackupsDir();
  const { manifest, data } = await readLogicalBackup(resolveBackupFilePath(options.fileName, backupsDir));
  if (manifest.dialect === conn.dialect) {
    const current = await migrationCount((text) => sqlFor(conn).all(text), conn.dialect);
    if (manifest.schemaVersion > current) {
      throw new BackupError('BACKUP_TOO_NEW', `The backup was made by a newer Mayo (${manifest.schemaVersion} migrations, this site has ${current}). Update Mayo first.`, 400);
    }
  }
  const safetyBackup = await createSiteBackup(conn, { backupsDir, prefix: 'pre-restore' });
  let tables: Record<string, number>;
  try {
    tables = await writeBackupData(conn, data);
  } catch (err) {
    const state = conn.mysql
      ? `MySQL may have applied part of it (schema changes cannot be rolled back there); restore ${safetyBackup.fileName} to go back`
      : 'nothing was changed';
    throw new BackupError('RESTORE_FAILED', `Restore failed, ${state}: ${err instanceof Error ? err.message : String(err)}`, 500);
  }
  if (conn.sqlite) {
    conn.sqlite.exec('DROP TABLE IF EXISTS posts_fts');
    ensureFtsIndex(conn.sqlite); // refills the search index from the restored posts
  }
  publicRouteCache.invalidateAll();
  invalidateRedirectCache();
  await invalidateNoCodeRoutes();
  return { restoredFrom: options.fileName, safetyBackup, tables };
}

/** A full backup of the site's database: a SQLite file copy, or a logical backup on PostgreSQL/MySQL. */
export async function createSiteBackup(
  conn: DatabaseConnection,
  options: { backupsDir?: string; prefix?: string; maxRetained?: number } = {}
): Promise<BackupInfo> {
  if (conn.sqlite) return createDatabaseBackup({ sqlite: conn.sqlite, ...options });
  return createLogicalBackup(conn, options);
}

/** Restores `*.db` (SQLite sites only) or `*.json.gz` (any engine). */
export async function restoreSiteBackup(
  conn: DatabaseConnection,
  options: { fileName: string; dbPath: string; backupsDir?: string }
): Promise<{ restoredFrom: string; safetyBackup: BackupInfo | null }> {
  if (options.fileName.endsWith('.json.gz')) return restoreLogicalBackup(conn, options);
  if (!conn.sqlite) {
    throw new BackupError('BACKUP_WRONG_ENGINE', `${options.fileName} is a SQLite file backup; this site uses ${conn.dialect}. Restore a .json.gz backup instead.`, 400);
  }
  return restoreDatabaseBackup(options);
}
