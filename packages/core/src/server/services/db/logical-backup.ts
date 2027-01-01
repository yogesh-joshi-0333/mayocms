/**
 * @module services/db/logical-backup.ts
 * @description Portable logical backups (`*.json.gz` in data/backups) for any engine: every core table
 * (read through Drizzle, so values are engine-neutral), the Model Builder / no-code route bookkeeping
 * tables and every `m_*` model and join table, plus a manifest (dialect, migration count, row counts,
 * created_at, sha256). Restore replaces all of that data in the current database, of the same or another
 * engine, and checks the row counts. It runs in one transaction on SQLite and PostgreSQL; MySQL commits
 * schema changes on its own, so there a safety backup taken first is the way back.
 *
 * The file is gzipped lines of JSON, so a large site is never held in memory: a header, then rows in
 * batches of one table each, then a last line with the row counts and the SHA-256 of all lines before
 * it. Format 1 (one JSON document, Mayo 0.1.0 before this change) is still restored.
 *
 * `createSiteBackup` / `restoreSiteBackup` are what the API, CLI, scheduler and Model Builder call:
 * SQLite sites keep their file copies (`*.db`), PostgreSQL and MySQL sites get logical backups.
 */

import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createGunzip, createGzip } from 'node:zlib';
import { and, eq, getTableName } from 'drizzle-orm';
import { isEmailConfigured, sendMail } from '../email/mailer.js';
import { getBrandName } from '../system/brand.js';
import { schemaFor, TABLE_KEYS, type DatabaseConnection, type DatabaseDialect } from '../../db/client.js';
import * as sqliteSchema from '../../db/schema.js';
import { execAll } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { ensureFtsIndex } from '../content/search-service.js';
import { invalidateRedirectCache } from '../content/redirect-service.js';
import { ensureRoutesTable, invalidateNoCodeRoutes } from '../routes/no-code-routes.js';
import { ensurePaymentTables } from '../payments/tables.js';
import { ensureAiTables } from '../ai/tables.js';
import { dialectDdl, inTransaction, listModels, sqlFor, type ModelDefinition } from '../schema/model-service.js';
import {
  assertBackupNotNewer,
  BackupError,
  createDatabaseBackup,
  listDatabaseBackups,
  verifySqliteBackupIntegrity,
  getBackupsDir,
  pruneOldBackups,
  resolveBackupFilePath,
  restoreDatabaseBackup,
  type BackupInfo,
} from './backup-service.js';
import { BATCH, eachBatch, keyColumns, runtimeKey, snapshot, type LooseDb } from './batches.js';
import { BOOKKEEPING_TABLES, modelTablesOf, rowsForTarget, writeRuntimeTables } from './db-switch.js';

type Row = Record<string, unknown>;
type DrizzleSelect = { select: (f: Record<string, unknown>) => { from: (t: never) => { where: (c: unknown) => PromiseLike<unknown[]> | { all: () => unknown[] } } } };
const FORMAT = 'mayo-logical-backup';
const CHUNK = 200;

export interface LogicalBackupManifest {
  format: typeof FORMAT;
  formatVersion: 1 | 2;
  dialect: DatabaseDialect;
  /** Mayo migrations applied on the source (per engine). */
  schemaVersion: number;
  createdAt: string;
  /** Row count per table: core tables by their SQL name, then runtime tables. */
  tables: Record<string, number>;
  /** Format 2: SHA-256 of every line before the last one. Format 1: of `JSON.stringify(data)`. */
  sha256: string;
}
interface BackupData {
  /** Core tables by Drizzle key (dialect-neutral). */
  core: Record<string, Row[]>;
  /** Runtime tables (mayo_models, mayo_model_changes, mayo_routes, m_*) by SQL name, raw values. */
  runtime: Record<string, Row[]>;
}
type Section = 'core' | 'runtime';
/** A verified backup, read one batch at a time. */
interface OpenBackup {
  manifest: LogicalBackupManifest;
  models: ModelDefinition[];
  rows(section: Section, table: string): AsyncIterable<Row[]>;
  /** Removes the temporary files. */
  close(): void;
}

const coreTables = (conn: DatabaseConnection) => schemaFor(conn.db) as unknown as Record<string, unknown>;

const MIGRATIONS_TABLE: Record<DatabaseDialect, string> = {
  sqlite: '__drizzle_migrations',
  postgres: 'drizzle.__drizzle_migrations',
  mysql: '__drizzle_migrations',
};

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
  await ensureAiTables(conn);
  const { quote } = dialectDdl(conn.dialect);
  const tables = coreTables(conn);
  mkdirSync(backupsDir, { recursive: true });
  const fileName = backupFileName(options.prefix ?? 'mayo-backup');
  const path = resolveBackupFilePath(fileName, backupsDir);

  // Written under another name, so a backup cut off by a crash or a full disk is never listed.
  const partial = `${path}.tmp`;
  const gzip = createGzip();
  const written = pipeline(gzip, createWriteStream(partial, { mode: 0o600 }));
  written.catch(() => undefined); // reported by the await below
  const hash = createHash('sha256');
  const writeLine = async (value: unknown) => {
    const line = `${JSON.stringify(value)}\n`;
    hash.update(line);
    if (!gzip.write(line)) await Promise.race([once(gzip, 'drain'), written]);
  };

  try {
    await snapshot(conn, async (db, raw) => {
      await writeLine({ format: FORMAT, formatVersion: 2, dialect: conn.dialect, schemaVersion: await migrationCount(raw, conn.dialect), createdAt: new Date().toISOString() });
      const counts: Record<string, number> = {};
      for (const key of TABLE_KEYS) {
        const name = getTableName(tables[key] as Parameters<typeof getTableName>[0]);
        const order = keyColumns(tables[key]);
        counts[name] = 0;
        await eachBatch(
          (offset) => execAll(db.select().from(tables[key]).orderBy(...order).limit(BATCH).offset(offset)),
          async (rows) => {
            counts[name]! += rows.length;
            await writeLine({ core: key, rows });
          }
        );
      }
      const models: ModelDefinition[] = [];
      const joins = new Set<string>();
      const dumpRuntime = async (table: string) => {
        counts[table] = 0;
        const order = runtimeKey(table, joins).map(quote).join(', ');
        await eachBatch(
          (offset) => raw(`SELECT * FROM ${quote(table)} ORDER BY ${order} LIMIT ${BATCH} OFFSET ${offset}`),
          async (rows) => {
            counts[table]! += rows.length;
            if (table === 'mayo_models') models.push(...rows.map((r) => JSON.parse(String(r.definition)) as ModelDefinition));
            await writeLine({ table, rows });
          }
        );
      };
      for (const table of BOOKKEEPING_TABLES) await dumpRuntime(table);
      for (const m of models) {
        const own = modelTablesOf(m);
        for (const join of own.slice(0, -1)) joins.add(join); // join tables come first, the model's table last
        for (const table of own) await dumpRuntime(table);
      }
      gzip.write(`${JSON.stringify({ end: true, tables: counts, sha256: hash.digest('hex') })}\n`);
    });
    gzip.end();
    await written;
    renameSync(partial, path);
  } catch (err) {
    gzip.destroy();
    await written.catch(() => undefined);
    rmSync(partial, { force: true });
    throw err;
  }
  if (options.maxRetained && options.maxRetained > 0) pruneOldBackups(backupsDir, options.maxRetained, fileName);
  const stats = statSync(path);
  return { fileName, sizeBytes: stats.size, createdAt: stats.mtime.toISOString() };
}

const corrupt = (message: string) => new BackupError('BACKUP_CORRUPT', message, 400);
const notABackup = () => new BackupError('BACKUP_INVALID_SCHEMA', 'File is not a Mayo logical backup.', 400);

/**
 * Every core table must be listed with the number of rows found. Table names are the same on every
 * engine. A core table missing from the manifest entirely is one the backup predates (it joined
 * TABLE_KEYS after the backup was made, e.g. mayo_model_snapshots): it restores as empty, like a
 * runtime table an older backup lacks. Rows found for an unlisted table are still corrupt.
 */
function checkCounts(manifest: LogicalBackupManifest, found: Map<string, number>): void {
  for (const key of TABLE_KEYS) {
    const name = getTableName(sqliteSchema[key] as Parameters<typeof getTableName>[0]);
    const listed = manifest.tables?.[name];
    if (listed === undefined && (found.get(`core:${key}`) ?? 0) === 0) continue;
    if (listed !== (found.get(`core:${key}`) ?? 0)) throw corrupt(`Row count of ${key} does not match the manifest.`);
  }
  const coreNames = new Set(TABLE_KEYS.map((k) => getTableName(sqliteSchema[k] as Parameters<typeof getTableName>[0])));
  for (const [table, expected] of Object.entries(manifest.tables)) {
    if (!coreNames.has(table) && expected !== (found.get(`runtime:${table}`) ?? 0)) throw corrupt(`Row count of ${table} does not match the manifest.`);
  }
}

/** What a restore accepts after unpacking: a small gzip file must not be able to fill the memory or the disk. */
export const RESTORE_LIMITS = { bytes: 4 * 1024 ** 3, line: 256 * 1024 ** 2 };

/** Passes the unpacked bytes on and stops with an error once the total, or one line, is bigger than the limits. */
function limitUnpacked(): Transform {
  let total = 0;
  let line = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      total += chunk.length;
      const lastBreak = chunk.lastIndexOf(10);
      line = lastBreak === -1 ? line + chunk.length : chunk.length - lastBreak - 1;
      if (total > RESTORE_LIMITS.bytes || line > RESTORE_LIMITS.line) done(new BackupError('BACKUP_CORRUPT', 'This backup is larger than a restore accepts.', 400));
      else done(null, chunk);
    },
  });
}

/** Format 1: the whole document is one line and is already in memory. */
function openSingleDocument(parsed: { manifest?: LogicalBackupManifest; data?: BackupData }): OpenBackup {
  const { manifest, data } = parsed;
  if (manifest?.format !== FORMAT || manifest.formatVersion !== 1 || !data || typeof data.core !== 'object' || typeof data.runtime !== 'object') throw notABackup();
  if (createHash('sha256').update(JSON.stringify(data)).digest('hex') !== manifest.sha256) throw corrupt('Backup checksum does not match its manifest.');
  const found = new Map<string, number>();
  for (const section of ['core', 'runtime'] as const) {
    for (const [table, rows] of Object.entries(data[section])) {
      if (!Array.isArray(rows)) throw corrupt(`Row count of ${table} does not match the manifest.`);
      found.set(`${section}:${table}`, rows.length);
    }
  }
  checkCounts(manifest, found);
  return {
    manifest,
    models: (data.runtime.mayo_models ?? []).map((r) => JSON.parse(String(r.definition)) as ModelDefinition),
    rows: async function* (section, table) {
      const rows = data[section][table] ?? [];
      for (let i = 0; i < rows.length; i += BATCH) yield rows.slice(i, i + BATCH);
    },
    close: () => undefined,
  };
}

/**
 * Verifies a logical backup (gzip, shape, sha256, row counts) before anything is written. Format 2
 * batches are spooled to one temporary file per table, because restore does not read them in file order.
 */
async function openBackup(path: string): Promise<OpenBackup> {
  if (!existsSync(path)) throw new BackupError('BACKUP_NOT_FOUND', 'Backup file not found.', 404);
  const spool = mkdtempSync(join(tmpdir(), 'mayo-restore-'));
  const close = () => rmSync(spool, { recursive: true, force: true });
  const source = createReadStream(path);
  const gunzip = createGunzip();
  let readError: unknown;
  const limit = limitUnpacked();
  source.on('error', (err) => gunzip.destroy(err));
  gunzip.on('error', (err) => {
    readError = err;
    limit.destroy(err); // the reader listens to `limit`: it must end too
  });
  const unreadable = () => new BackupError('BACKUP_CORRUPT', 'Backup file is not a readable gzip JSON backup.', 400);
  try {
    const lines = createInterface({ input: source.pipe(gunzip).pipe(limit), crlfDelay: Infinity });
    limit.on('error', (err) => {
      readError = err;
      lines.close(); // a stream that stopped with an error does not end the reader by itself
    });
    const hash = createHash('sha256');
    // Table names from the file never become paths: the spool files are numbered.
    const files = new Map<string, string>();
    const found = new Map<string, number>();
    const models: ModelDefinition[] = [];
    let header: LogicalBackupManifest | undefined;
    let manifest: LogicalBackupManifest | undefined;
    for await (const line of lines) {
      if (!line) continue;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(line) as Record<string, unknown>;
      } catch {
        throw unreadable();
      }
      if (!header) {
        if (entry.manifest) {
          close();
          return openSingleDocument(entry as Parameters<typeof openSingleDocument>[0]);
        }
        if (entry.format !== FORMAT || entry.formatVersion !== 2) throw notABackup();
        header = entry as unknown as LogicalBackupManifest;
      } else if (manifest) {
        throw corrupt('Backup has data after its last line.');
      } else if (entry.end) {
        if (hash.digest('hex') !== entry.sha256) throw corrupt('Backup checksum does not match its manifest.');
        manifest = { ...header, tables: entry.tables as Record<string, number>, sha256: String(entry.sha256) };
        continue;
      } else {
        const section: Section = entry.core !== undefined ? 'core' : 'runtime';
        const table = String(entry.core ?? entry.table);
        const rows = entry.rows;
        if (!Array.isArray(rows) || (section === 'core' && !(TABLE_KEYS as readonly string[]).includes(table))) throw notABackup();
        const id = `${section}:${table}`;
        let file = files.get(id);
        if (!file) files.set(id, (file = join(spool, `${files.size}.ndjson`)));
        appendFileSync(file, `${JSON.stringify(rows)}\n`, { mode: 0o600 });
        found.set(id, (found.get(id) ?? 0) + rows.length);
        if (id === 'runtime:mayo_models') models.push(...(rows as Row[]).map((r) => JSON.parse(String(r.definition)) as ModelDefinition));
      }
      hash.update(`${line}\n`);
    }
    if (readError) throw readError instanceof BackupError ? readError : unreadable();
    if (!header) throw unreadable();
    if (!manifest) throw corrupt('Backup is incomplete: its last line is missing.');
    checkCounts(manifest, found);
    return {
      manifest,
      models,
      rows: async function* (section, table) {
        const file = files.get(`${section}:${table}`);
        if (!file) return;
        for await (const line of createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
          if (line) yield JSON.parse(line) as Row[];
        }
      },
      close,
    };
  } catch (err) {
    close();
    source.destroy();
    if (err instanceof BackupError) throw err;
    throw unreadable();
  }
}

/** Replaces all Mayo data in `conn` with the backup's. Returns row counts per table. */
async function writeBackupData(conn: DatabaseConnection, backup: OpenBackup): Promise<Record<string, number>> {
  await listModels(conn);
  await ensureRoutesTable(conn);
  await ensurePaymentTables(conn);
  await ensureAiTables(conn);
  const destModels = await listModels(conn);
  const tables = coreTables(conn);
  const db = conn.db as unknown as LooseDb;
  const { quote } = dialectDdl(conn.dialect);
  const { models } = backup;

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
        let expected = 0;
        for await (const rows of backup.rows('core', key)) {
          expected += rows.length;
          for (let i = 0; i < rows.length; i += CHUNK) {
            const q = db.insert(tables[key]).values(rowsForTarget(key, rows.slice(i, i + CHUNK))).toSQL();
            await sql.run(q.sql, q.params);
          }
        }
        const name = getTableName(tables[key] as Parameters<typeof getTableName>[0]);
        const [row] = await sql.all(`SELECT COUNT(*) AS n FROM ${quote(name)}`);
        if (Number(row?.n ?? 0) !== expected) throw new Error(`Restore check failed for ${name}: ${expected} rows in the backup, ${Number(row?.n ?? 0)} restored.`);
        counts[name] = expected;
      }
      const runtime = await writeRuntimeTables({ models, rows: (t) => backup.rows('runtime', t), has: (t) => Object.hasOwn(backup.manifest.tables, t) }, sql, conn.dialect, destModels);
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
  const backup = await openBackup(resolveBackupFilePath(options.fileName, backupsDir));
  let safetyBackup: BackupInfo;
  let tables: Record<string, number>;
  try {
    const { manifest } = backup;
    if (manifest.dialect === conn.dialect) {
      const current = await migrationCount((text) => sqlFor(conn).all(text), conn.dialect);
      if (manifest.schemaVersion > current) {
        throw new BackupError('BACKUP_TOO_NEW', `The backup was made by a newer Mayo (${manifest.schemaVersion} migrations, this site has ${current}). Update Mayo first.`, 400);
      }
    }
    safetyBackup = await createSiteBackup(conn, { backupsDir, prefix: 'pre-restore' });
    try {
      tables = await writeBackupData(conn, backup);
    } catch (err) {
      const state = conn.mysql
        ? `MySQL may have applied part of it (schema changes cannot be rolled back there); restore ${safetyBackup.fileName} to go back`
        : 'nothing was changed';
      throw new BackupError('RESTORE_FAILED', `Restore failed, ${state}: ${err instanceof Error ? err.message : String(err)}`, 500);
    }
  } finally {
    backup.close();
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

export interface BackupVerifyReport {
  fileName: string;
  format: 'sqlite' | 'logical';
  /** Row counts per table (logical backups only). */
  tables: Record<string, number>;
  createdAt: string | null;
}

/**
 * Checks that a backup can be restored (integrity, checksum, row counts, not made by a newer Mayo)
 * without touching the live database or writing any file.
 */
export async function verifyBackupFile(
  conn: DatabaseConnection,
  options: { fileName: string; backupsDir?: string }
): Promise<BackupVerifyReport> {
  const backupsDir = options.backupsDir ?? getBackupsDir();
  const path = resolveBackupFilePath(options.fileName, backupsDir);
  if (options.fileName.endsWith('.json.gz')) {
    const backup = await openBackup(path);
    try {
      const { manifest } = backup;
      if (manifest.dialect === conn.dialect) {
        const current = await migrationCount((text) => sqlFor(conn).all(text), conn.dialect);
        if (manifest.schemaVersion > current) {
          throw new BackupError('BACKUP_TOO_NEW', `The backup was made by a newer Mayo (${manifest.schemaVersion} migrations, this site has ${current}). Update Mayo first.`, 400);
        }
      }
      return { fileName: options.fileName, format: 'logical', tables: manifest.tables, createdAt: manifest.createdAt ?? null };
    } finally {
      backup.close();
    }
  }
  if (!conn.sqlite) {
    throw new BackupError('BACKUP_WRONG_ENGINE', `${options.fileName} is a SQLite file backup; this site uses ${conn.dialect}. Restore a .json.gz backup instead.`, 400);
  }
  verifySqliteBackupIntegrity(path);
  assertBackupNotNewer(path);
  return { fileName: options.fileName, format: 'sqlite', tables: {}, createdAt: statSync(path).mtime.toISOString() };
}

/**
 * Verifies the newest backup. A corrupt one emails the active super-admins (once per file per process) and is returned
 * as `{ ok: false }`; it never throws.
 */
const announcedCorrupt = new Set<string>();
export async function verifyLatestBackup(
  conn: DatabaseConnection,
  options: { backupsDir?: string } = {}
): Promise<{ ok: boolean; fileName: string | null; error?: string }> {
  const backupsDir = options.backupsDir ?? getBackupsDir();
  const latest = listDatabaseBackups(backupsDir).find((b) => !b.fileName.startsWith('pre-'));
  if (!latest) return { ok: true, fileName: null };
  try {
    await verifyBackupFile(conn, { fileName: latest.fileName, backupsDir });
    return { ok: true, fileName: latest.fileName };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (!announcedCorrupt.has(latest.fileName) && isEmailConfigured()) {
      announcedCorrupt.add(latest.fileName);
      try {
        const users = coreTables(conn).users as Record<string, never>;
        const admins = await execAll((conn.db as unknown as DrizzleSelect).select({ email: users.email }).from(users as never)
          .where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'))));
        const brand = await getBrandName(conn.db);
        for (const a of admins as Array<{ email: string }>) {
          await sendMail({
            to: a.email,
            subject: `Your latest ${brand} backup failed verification`,
            text: `The backup ${latest.fileName} cannot be restored: ${error.slice(0, 300)}\n\nCreate a new one under Admin → Tools → Backups.`,
          });
        }
      } catch {
        // mail is best effort
      }
    }
    return { ok: false, fileName: latest.fileName, error };
  }
}

/** Restores `*.db` (SQLite sites only) or `*.json.gz` (any engine). `dryRun` only verifies and changes nothing. */
export async function restoreSiteBackup(
  conn: DatabaseConnection,
  options: { fileName: string; dbPath: string; backupsDir?: string; dryRun?: boolean }
): Promise<{ restoredFrom: string; safetyBackup: BackupInfo | null; dryRun?: boolean; report?: BackupVerifyReport }> {
  if (options.dryRun) {
    const report = await verifyBackupFile(conn, options);
    return { restoredFrom: options.fileName, safetyBackup: null, dryRun: true, report };
  }
  if (options.fileName.endsWith('.json.gz')) return restoreLogicalBackup(conn, options);
  if (!conn.sqlite) {
    throw new BackupError('BACKUP_WRONG_ENGINE', `${options.fileName} is a SQLite file backup; this site uses ${conn.dialect}. Restore a .json.gz backup instead.`, 400);
  }
  return restoreDatabaseBackup(options);
}
