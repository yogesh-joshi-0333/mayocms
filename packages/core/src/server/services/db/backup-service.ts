/**
 * @module services/db/backup-service.ts
 * @description Online SQLite backup, integrity verification, retention pruning,
 * and rollback-safe restoration using better-sqlite3's native backup API.
 * PostgreSQL/MySQL sites get logical `*.json.gz` backups (logical-backup.ts); both kinds share this folder,
 * listing, pruning and file-name rules.
 */

import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, accessSync, constants } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import Database from 'better-sqlite3';
import { closeDatabase, getDatabase, requireSqlite } from '../../db/client.js';
import { latestMigrationTime, runMigrations } from '../../db/migrate.js';
import { getSiteDir } from '../../config/paths.js';
import { getEnvConfig, type EnvConfig } from '../../config/env.js';
import { S3StorageProvider } from '../media/storage-provider.js';
import { createLogger } from '../../logger.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { invalidateRedirectCache } from '../content/redirect-service.js';
import { resetIndexingCache } from '../content/search-visibility.js';
import { invalidateNoCodeRoutes } from '../routes/no-code-routes.js';
import { holdsSingletonLease } from '../shared/shared-state.js';
import { readOpsSettings, type OpsSettings } from '../system/ops-settings.js';

const backupLogger = createLogger();
const SAFE_BACKUP_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:db|json\.gz)$/;

export interface BackupInfo {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

export class BackupError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function getBackupsDir(baseDir: string = getSiteDir()): string {
  return join(baseDir, 'data', 'backups');
}

export function resolveBackupFilePath(fileName: string, backupsDir: string): string {
  if (!SAFE_BACKUP_FILENAME_RE.test(fileName) || fileName.includes('..')) {
    throw new BackupError('INVALID_BACKUP_NAME', 'Invalid backup filename.', 400);
  }
  const resolvedRoot = resolve(backupsDir);
  const fullPath = resolve(resolvedRoot, fileName);
  if (!fullPath.startsWith(resolvedRoot + sep)) {
    throw new BackupError('INVALID_BACKUP_NAME', 'Backup path escapes backup directory.', 400);
  }
  return fullPath;
}

export function verifySqliteBackupIntegrity(backupPath: string): void {
  if (!existsSync(backupPath)) {
    throw new BackupError('BACKUP_NOT_FOUND', 'Backup file not found.', 404);
  }
  let probe: Database.Database | null = null;
  try {
    probe = new Database(backupPath, { readonly: true, fileMustExist: true });
    const integrity = probe.pragma('integrity_check', { simple: true }) as string;
    if (integrity !== 'ok') {
      throw new BackupError('BACKUP_CORRUPT', `Backup failed integrity_check: ${integrity}`, 400);
    }
    const tables = probe
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'posts', 'site_settings')")
      .all() as Array<{ name: string }>; // Intentional: raw better-sqlite3 backup probe, not Drizzle
    if (tables.length < 3) {
      throw new BackupError('BACKUP_INVALID_SCHEMA', 'Backup does not contain a valid Mayo database schema.', 400);
    }
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError(
      'BACKUP_CORRUPT',
      'This backup file is damaged or is not a Mayo backup. Choose another one.',
      400
    );
  } finally {
    if (probe?.open) {
      probe.close();
    }
  }
}

/**
 * Refuses a backup whose schema was made by a newer Mayo: this version cannot know its tables,
 * and running it would break pages. Backups from older versions are fine (they are migrated).
 */
export function assertBackupNotNewer(backupPath: string, newestKnown: number = latestMigrationTime()): void {
  const probe = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    const hasTable = probe
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
      .get(); // Intentional: raw better-sqlite3 backup probe, not Drizzle
    if (!hasTable) return;
    const row = probe.prepare('SELECT MAX(created_at) AS newest FROM __drizzle_migrations').get() as { newest: number | string | null };
    if (row.newest !== null && Number(row.newest) > newestKnown) {
      throw new BackupError('BACKUP_TOO_NEW', 'This backup was made by a newer version of Mayo. Update Mayo first, then restore it.', 409);
    }
  } finally {
    probe.close();
  }
}

/** Forgets everything remembered about the old database after it was replaced. */
async function forgetDatabaseCaches(): Promise<void> {
  publicRouteCache.invalidateAll();
  invalidateRedirectCache();
  resetIndexingCache();
  await invalidateNoCodeRoutes();
}

/** Deletes a backup with the -wal and -shm files an earlier look at it may have left. */
function removeBackupFile(path: string, options: { force: boolean }): void {
  rmSync(path, options);
  for (const sidecar of [`${path}-wal`, `${path}-shm`]) rmSync(sidecar, { force: true });
}

export function listDatabaseBackups(backupsDir: string = getBackupsDir()): BackupInfo[] {
  if (!existsSync(backupsDir)) return [];

  const entries = readdirSync(backupsDir, { withFileTypes: true });
  const items: BackupInfo[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !SAFE_BACKUP_FILENAME_RE.test(entry.name)) continue;
    const stats = statSync(join(backupsDir, entry.name));
    const item = { fileName: entry.name, sizeBytes: stats.size, createdAt: stats.mtime.toISOString() };
    items.push({ ...item, createdAt: new Date(backupTimeMs(item)).toISOString() });
  }

  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.fileName.localeCompare(a.fileName));
  return items;
}

/**
 * Backups that a saved update snapshot (data/updates/<id>/meta.json, next to data/backups) would restore on rollback.
 * Pruning keeps them, so "roll back with the database" keeps working after many scheduled backups (scan A8).
 */
function backupsNeededByUpdateSnapshots(backupsDir: string): Set<string> {
  const needed = new Set<string>();
  const updatesDir = join(dirname(resolve(backupsDir)), 'updates');
  if (!existsSync(updatesDir)) return needed;
  for (const entry of readdirSync(updatesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(readFileSync(join(updatesDir, entry.name, 'meta.json'), 'utf8')) as { databaseBackup?: unknown };
      if (typeof meta.databaseBackup === 'string') needed.add(meta.databaseBackup);
    } catch {
      // an incomplete snapshot has no meta.json and is never offered for rollback
    }
  }
  return needed;
}


export interface GfsRetentionPolicy {
  daily: number;
  weekly: number;
  monthly: number;
}


/**
 * At most this many backups may wait for an offsite copy. A pending entry
 * protects its file from pruning, so an uncapped list (a long bucket outage
 * with daily backups) would keep every backup forever and defeat both GFS
 * retention and the owner's cap. Past the cap the oldest entries drop off:
 * their files become prunable again, and the health error stays visible.
 */
export const MAX_OFFSITE_PENDING = 10;

/** The backup's own clock: the ISO stamp in its file name, else its mtime (which copies change). */
function backupTimeMs(item: BackupInfo): number {
  const m = /(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3})Z)?/.exec(item.fileName);
  if (m) {
    const ms = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, +(m[7] ?? 0));
    // Date.UTC rolls an impossible stamp (month 13, Feb 29 in a plain year)
    // into a real later date; only a stamp that round-trips is the backup's
    // clock, otherwise the file time below is the honest one.
    const d = new Date(ms);
    if (
      Number.isFinite(ms) &&
      d.getUTCFullYear() === +m[1]! &&
      d.getUTCMonth() === +m[2]! - 1 &&
      d.getUTCDate() === +m[3]! &&
      d.getUTCHours() === +m[4]! &&
      d.getUTCMinutes() === +m[5]! &&
      d.getUTCSeconds() === +m[6]!
    ) return ms;
  }
  const ms = Date.parse(item.createdAt);
  return Number.isFinite(ms) ? ms : 0;
}




// --- Offsite destination state: pending copies + health, in a sidecar next to the backups ---

export interface OffsitePendingEntry {
  fileName: string;
  attempts: number;
  lastError: string;
  nextTryAt: string;
}

export interface BackupDestinationHealth {
  configured: boolean;
  bucket: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  pending: OffsitePendingEntry[];
  local?: { writable: boolean; backupCount: number; totalBytes: number; newestAt: string | null; oldestAt: string | null };
  offsite?: { configured: boolean; sameAsMediaBucket: boolean };
  schedule?: { intervalHours: number; retentionCount: number; nextDueAt: string | null; overdue: boolean };
}

interface OffsiteState {
  bucket: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  pending: OffsitePendingEntry[];
}

/** A failed offsite copy is retried on the hourly scheduler check, with growing pauses. */
const OFFSITE_RETRY_DELAYS_MS = [60 * 60 * 1000, 4 * 60 * 60 * 1000, 12 * 60 * 60 * 1000];



/** Removes pending entries whose local file was pruned, so health stays honest. */
function dropPendingEntries(backupsDir: string, fileNames: string[]): void {
  const state = readOffsiteState(backupsDir);
  const pending = state.pending.filter((e) => !fileNames.includes(e.fileName));
  if (pending.length !== state.pending.length) writeOffsiteState(backupsDir, { ...state, pending });
}


/**
 * Keeps the newest `maxRetained` backups, plus any snapshot backups (the
 * way back from an update, scan A8). Pending-offsite backups are preferred
 * inside the cap, but never past it, so a long offsite outage cannot fill
 * the disk. The newest backup and `keepFileName` (the file a caller just
 * created, which may not sort newest after a clock move or a same-second
 * tie) are always kept: pending copies must never fill the cap first and
 * delete the backup that was just made.
 */
export function pruneOldBackups(backupsDir: string, maxRetained: number, keepFileName?: string): number {
  if (maxRetained <= 0) return 0;
  const items = [...listDatabaseBackups(backupsDir)]
    .sort((a, b) => backupTimeMs(b) - backupTimeMs(a) || b.fileName.localeCompare(a.fileName));
  if (items.length <= maxRetained) return 0;

  const snapshotNames = backupsNeededByUpdateSnapshots(backupsDir);
  const pendingNames = new Set(readOffsiteState(backupsDir).pending.map((e) => e.fileName));
  const keep = new Set<string>();
  for (const item of items) if (snapshotNames.has(item.fileName)) keep.add(item.fileName);
  const snapshotCount = keep.size;
  if (items[0]) keep.add(items[0].fileName);
  if (keepFileName && items.some((item) => item.fileName === keepFileName)) keep.add(keepFileName);
  // Snapshot backups sit outside the cap; the newest/new file sit inside
  // it, unless keeping them all already exceeds it.
  const target = Math.max(maxRetained + snapshotCount, keep.size);
  // Newest pending first, then newest overall, until the cap is full.
  for (const item of items) {
    if (keep.size >= target) break;
    if (pendingNames.has(item.fileName)) keep.add(item.fileName);
  }
  for (const item of items) {
    if (keep.size >= target) break;
    keep.add(item.fileName);
  }
  let deleted = 0;
  const deletedNames: string[] = [];
  for (const item of items) {
    if (keep.has(item.fileName)) continue;
    try {
      removeBackupFile(resolveBackupFilePath(item.fileName, backupsDir), { force: true });
      deleted += 1;
      deletedNames.push(item.fileName);
    } catch {
      // Best-effort pruning
    }
  }
  if (deletedNames.length) dropPendingEntries(backupsDir, deletedNames);
  return deleted;
}


export const DEFAULT_GFS_POLICY: GfsRetentionPolicy = { daily: 7, weekly: 4, monthly: 6 };

/** A backup's own clock: the stamp in its file name, else the file time (copying changes that). */
export function backupDateOf(item: BackupInfo): Date {
  return new Date(backupTimeMs(item));
}

function isoWeekKey(ms: number): string {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const thursday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.floor((thursday.getTime() - yearStart) / (7 * 24 * 60 * 60 * 1000)) + 1;
  return `${thursday.getUTCFullYear()}-W${week}`;
}

/**
 * Grandfather-father-son keep set: the newest backup of each of the last
 * `daily` days and the oldest of each of the last `weekly` ISO weeks and
 * `monthly` months (the start-of-period snapshot gives the depth; union, so
 * the default keeps at most 7+4+6=17), always the newest overall, and any
 * `pre-*` safety backup younger than 7 days (never prune the way back
 * mid-incident).
 */
export function selectGfsKeep(
  items: BackupInfo[],
  policy: GfsRetentionPolicy = DEFAULT_GFS_POLICY,
  now: Date | number = new Date()
): Set<string> {
  const nowMs = now instanceof Date ? now.getTime() : now;
  const sorted = [...items].sort((a, b) => backupTimeMs(b) - backupTimeMs(a) || b.fileName.localeCompare(a.fileName));
  const keep = new Set<string>();
  if (sorted[0]) keep.add(sorted[0].fileName);
  const buckets: Array<{ limit: number; oldest: boolean; key: (ms: number) => string }> = [
    { limit: policy.daily, oldest: false, key: (ms) => new Date(ms).toISOString().slice(0, 10) },
    { limit: policy.weekly, oldest: true, key: isoWeekKey },
    { limit: policy.monthly, oldest: true, key: (ms) => new Date(ms).toISOString().slice(0, 7) },
  ];
  for (const bucket of buckets) {
    const seen = new Set<string>();
    // Periods are counted newest-first either way; within a period the
    // representative is its newest (daily) or oldest (weekly/monthly) backup.
    const periods: string[] = [];
    for (const item of sorted) {
      const key = bucket.key(backupTimeMs(item));
      if (!periods.includes(key)) periods.push(key);
    }
    const wanted = new Set(periods.slice(0, Math.max(0, bucket.limit)));
    for (const item of bucket.oldest ? [...sorted].reverse() : sorted) {
      const key = bucket.key(backupTimeMs(item));
      if (!wanted.has(key) || seen.has(key)) continue;
      seen.add(key);
      keep.add(item.fileName);
    }
  }
  for (const item of sorted) {
    if (item.fileName.startsWith('pre-') && nowMs - backupTimeMs(item) < 7 * 24 * 60 * 60 * 1000) keep.add(item.fileName);
  }
  return keep;
}

/**
 * Prunes to the GFS keep set. Update-snapshot backups are always kept
 * (rollback needs them); pending-offsite backups are kept within the
 * owner's retention cap, never past it. `keepFileName` (the backup a caller
 * just created, which may not sort newest after a clock move) is always kept.
 */
export function pruneBackupsGfs(
  backupsDir: string,
  policy: GfsRetentionPolicy = DEFAULT_GFS_POLICY,
  now: Date | number = new Date(),
  maxRetained = 0,
  keepFileName?: string
): number {
  const nowMs = now instanceof Date ? now.getTime() : now;
  const items = listDatabaseBackups(backupsDir);
  const keep = selectGfsKeep(items, policy, nowMs);
  const snapshotNames = backupsNeededByUpdateSnapshots(backupsDir);
  const pendingNames = new Set(readOffsiteState(backupsDir).pending.map((e) => e.fileName));
  for (const name of snapshotNames) keep.add(name);
  for (const name of pendingNames) keep.add(name);
  if (keepFileName && items.some((item) => item.fileName === keepFileName)) keep.add(keepFileName);
  // The owner's retention cap wins over GFS depth and over pending-offsite
  // protection: drop the oldest plain GFS keeps first, then the oldest
  // pending files, never the newest, the just-created backup, a snapshot
  // backup, or a young pre-*.
  if (maxRetained > 0 && keep.size > maxRetained) {
    const newest = [...items].sort((a, b) => backupTimeMs(b) - backupTimeMs(a))[0]?.fileName;
    const droppable = items
      .filter((i) => keep.has(i.fileName) && i.fileName !== newest && i.fileName !== keepFileName && !snapshotNames.has(i.fileName)
        && !(i.fileName.startsWith('pre-') && nowMs - backupTimeMs(i) < 7 * 24 * 60 * 60 * 1000))
      .sort((a, b) => Number(pendingNames.has(a.fileName)) - Number(pendingNames.has(b.fileName))
        || backupTimeMs(a) - backupTimeMs(b));
    for (const item of droppable) {
      if (keep.size <= maxRetained) break;
      keep.delete(item.fileName);
    }
  }
  let deleted = 0;
  const deletedNames: string[] = [];
  for (const item of items) {
    if (keep.has(item.fileName)) continue;
    try {
      removeBackupFile(resolveBackupFilePath(item.fileName, backupsDir), { force: true });
      deleted += 1;
      deletedNames.push(item.fileName);
    } catch {
      // Best-effort pruning
    }
  }
  if (deletedNames.length) dropPendingEntries(backupsDir, deletedNames);
  return deleted;
}

export interface BackupPruneOptions {
  /** Newest backups always kept (at least 1). */
  keepCount: number;
  /** When set, backups younger than this are also kept. */
  olderThanDays?: number;
  now?: Date;
}

export interface BackupPrunePlan {
  keepCount: number;
  olderThanDays: number | null;
  total: number;
  totalBytes: number;
  kept: BackupInfo[];
  /** Safety (`pre-*`) and update-snapshot backups: never pruned by hand. */
  protected: BackupInfo[];
  candidates: BackupInfo[];
  candidateBytes: number;
}

/**
 * What a manual prune would remove, without removing anything. A backup is a
 * candidate only when it is beyond the newest `keepCount` AND (when an age is
 * given) older than that age. Safety backups taken before a restore/update and
 * backups an update snapshot would roll back to are protected: deleting those
 * by hand would quietly break the way back.
 */
export function planBackupPrune(backupsDir: string, options: BackupPruneOptions): BackupPrunePlan {
  const keepCount = Math.max(1, Math.floor(options.keepCount) || 1);
  const olderThanDays =
    options.olderThanDays === undefined ? null : Math.max(0, Math.floor(options.olderThanDays) || 0);
  const nowMs = (options.now ?? new Date()).getTime();
  const items = listDatabaseBackups(backupsDir);
  const snapshotNeeded = backupsNeededByUpdateSnapshots(backupsDir);
  const kept: BackupInfo[] = [];
  const protectedItems: BackupInfo[] = [];
  const candidates: BackupInfo[] = [];
  // Protected files do not use up the number to keep: three safety backups must not cost three ordinary ones.
  let ordinary = 0;
  items.forEach((item) => {
    const ageDays = (nowMs - Date.parse(item.createdAt)) / 86_400_000;
    if (item.fileName.startsWith('pre-') || snapshotNeeded.has(item.fileName)) protectedItems.push(item);
    else if (ordinary++ < keepCount || (olderThanDays !== null && ageDays <= olderThanDays)) kept.push(item);
    else candidates.push(item);
  });
  return {
    keepCount,
    olderThanDays,
    total: items.length,
    totalBytes: items.reduce((sum, i) => sum + i.sizeBytes, 0),
    kept,
    protected: protectedItems,
    candidates,
    candidateBytes: candidates.reduce((sum, i) => sum + i.sizeBytes, 0),
  };
}

export interface BackupPruneResult extends BackupPrunePlan {
  dryRun: boolean;
  deleted: string[];
  failed: string[];
  bytesFreed: number;
}

/** Applies planBackupPrune. Dry-run (the default at every surface) deletes nothing. */
export function pruneBackups(
  backupsDir: string,
  options: BackupPruneOptions & { dryRun: boolean }
): BackupPruneResult {
  const plan = planBackupPrune(backupsDir, options);
  const deleted: string[] = [];
  const failed: string[] = [];
  let bytesFreed = 0;
  if (!options.dryRun) {
    for (const candidate of plan.candidates) {
      try {
        removeBackupFile(resolveBackupFilePath(candidate.fileName, backupsDir), { force: false });
        deleted.push(candidate.fileName);
        bytesFreed += candidate.sizeBytes;
      } catch {
        failed.push(candidate.fileName);
      }
    }
  }
  return { ...plan, dryRun: options.dryRun, deleted, failed, bytesFreed };
}

/** Counts for Admin → Tools: how much room backups take, newest and oldest. */
export function backupSummary(backupsDir: string): {
  count: number;
  totalBytes: number;
  newestAt: string | null;
  oldestAt: string | null;
} {
  const items = listDatabaseBackups(backupsDir);
  return {
    count: items.length,
    totalBytes: items.reduce((sum, i) => sum + i.sizeBytes, 0),
    newestAt: items[0]?.createdAt ?? null,
    oldestAt: items[items.length - 1]?.createdAt ?? null,
  };
}

export async function createDatabaseBackup(options: {
  sqlite: Database.Database;
  backupsDir?: string;
  prefix?: string;
  maxRetained?: number;
}): Promise<BackupInfo> {
  const backupsDir = options.backupsDir ?? getBackupsDir();
  mkdirSync(backupsDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = randomBytes(3).toString('hex');
  const prefix = options.prefix ?? 'mayo-backup';
  const fileName = `${prefix}-${stamp}-${suffix}.db`;
  const destPath = resolveBackupFilePath(fileName, backupsDir);

  try {
    await options.sqlite.backup(destPath);
    verifySqliteBackupIntegrity(destPath);
    // The copy inherits the live database's WAL mode; every later look at it would leave -wal and -shm files beside it.
    const copy = new Database(destPath);
    try {
      copy.pragma('journal_mode = DELETE');
    } finally {
      copy.close();
    }
    verifySqliteBackupIntegrity(destPath);
  } catch (err) {
    // A failed or partial backup must not stay in the folder: listed as the
    // newest backup it would make the scheduler skip its next run and could
    // push a good older backup out of retention.
    removeBackupFile(destPath, { force: true });
    throw err;
  }

  if (options.maxRetained && options.maxRetained > 0) {
    pruneOldBackups(backupsDir, options.maxRetained, fileName);
  }

  const stats = statSync(destPath);
  return {
    fileName,
    sizeBytes: stats.size,
    createdAt: stats.mtime.toISOString(),
  };
}

export async function restoreDatabaseBackup(options: {
  fileName: string;
  dbPath: string;
  backupsDir?: string;
}): Promise<{ restoredFrom: string; safetyBackup: BackupInfo | null }> {
  const backupsDir = options.backupsDir ?? getBackupsDir();
  const sourcePath = resolveBackupFilePath(options.fileName, backupsDir);
  verifySqliteBackupIntegrity(sourcePath);
  assertBackupNotNewer(sourcePath);

  let safetyBackup: BackupInfo | null = null;
  if (existsSync(options.dbPath)) {
    const sqlite = requireSqlite(getDatabase(options.dbPath));
    safetyBackup = await createDatabaseBackup({
      sqlite,
      backupsDir,
      prefix: 'pre-restore',
    });
  }

  closeDatabase();

  try {
    mkdirSync(resolve(options.dbPath, '..'), { recursive: true });
    for (const sidecar of [`${options.dbPath}-wal`, `${options.dbPath}-shm`]) {
      if (existsSync(sidecar)) {
        rmSync(sidecar, { force: true });
      }
    }
    copyFileSync(sourcePath, options.dbPath);
    // A backup from an older Mayo lacks the newer tables and columns: bring it up to date now,
    // not at the next restart. Drizzle runs the pending migrations in one transaction.
    runMigrations(getDatabase(options.dbPath).db);
  } catch (err) {
    if (safetyBackup) {
      try {
        closeDatabase();
        const safetyPath = resolveBackupFilePath(safetyBackup.fileName, backupsDir);
        for (const sidecar of [`${options.dbPath}-wal`, `${options.dbPath}-shm`]) {
          rmSync(sidecar, { force: true });
        }
        copyFileSync(safetyPath, options.dbPath);
        getDatabase(options.dbPath);
      } catch {
        // Best-effort rollback
      }
    }
    await forgetDatabaseCaches().catch(() => undefined);
    throw err;
  }
  await forgetDatabaseCaches();

  return {
    restoredFrom: options.fileName,
    safetyBackup,
  };
}

export function deleteDatabaseBackup(fileName: string, backupsDir: string = getBackupsDir()): void {
  const fullPath = resolveBackupFilePath(fileName, backupsDir);
  if (!existsSync(fullPath)) {
    throw new BackupError('BACKUP_NOT_FOUND', 'Backup file not found.', 404);
  }
  removeBackupFile(fullPath, { force: true });
}


/** Off-site destination state (task 165): pending copies + last result, in a sidecar next to the backups.
 * The name never matches the backup filename rule, so it is never listed or pruned as a backup.
 * It holds no secrets: bucket name and a truncated error only. */
const OFFSITE_STATE_FILE = '.offsite-state.json';
const OFFSITE_PENDING_FILE = '.offsite-pending.json';

function readOffsiteState(backupsDir: string): OffsiteState {
  const merged: OffsiteState = { bucket: null, lastSuccessAt: null, lastError: null, pending: [] };
  const seen = new Set<string>();
  // Read both sidecar names: earlier builds wrote .offsite-pending.json.
  for (const file of [OFFSITE_PENDING_FILE, OFFSITE_STATE_FILE]) {
    try {
      const raw = JSON.parse(readFileSync(join(backupsDir, file), 'utf8')) as Partial<OffsiteState>;
      if (typeof raw.bucket === 'string') merged.bucket = raw.bucket;
      if (typeof raw.lastSuccessAt === 'string') merged.lastSuccessAt = raw.lastSuccessAt;
      if (typeof raw.lastError === 'string') merged.lastError = raw.lastError;
      if (Array.isArray(raw.pending)) {
        for (const e of raw.pending) {
          if (!e || typeof e.fileName !== 'string' || !SAFE_BACKUP_FILENAME_RE.test(e.fileName) || seen.has(e.fileName)) continue;
          seen.add(e.fileName);
          merged.pending.push(e);
        }
      }
    } catch { /* missing or unreadable sidecar: no pending state from it */ }
  }
  merged.pending = merged.pending.slice(-MAX_OFFSITE_PENDING);
  return merged;
}

function writeOffsiteState(backupsDir: string, state: OffsiteState): void {
  try {
    mkdirSync(backupsDir, { recursive: true });
    const capped = { ...state, pending: state.pending.slice(-MAX_OFFSITE_PENDING) };
    const tmp = join(backupsDir, `${OFFSITE_STATE_FILE}.tmp`);
    writeFileSync(tmp, JSON.stringify(capped, null, 2));
    renameSync(tmp, join(backupsDir, OFFSITE_STATE_FILE));
    // Keep the legacy name in sync so no stale pending list resurrects.
    rmSync(join(backupsDir, OFFSITE_PENDING_FILE), { force: true });
  } catch { /* health state must never break a backup */ }
}

function dropPendingForMissingFiles(backupsDir: string): void {
  const state = readOffsiteState(backupsDir);
  const left = state.pending.filter((x) => existsSync(join(backupsDir, x.fileName)));
  if (left.length !== state.pending.length) writeOffsiteState(backupsDir, { ...state, pending: left });
}

export function getBackupDestinationHealth(backupsDir: string = getBackupsDir(), env: EnvConfig = getEnvConfig()): BackupDestinationHealth {
  const state = readOffsiteState(backupsDir);
  return {
    configured: Boolean(env.BACKUP_S3_BUCKET),
    bucket: env.BACKUP_S3_BUCKET || state.bucket,
    pending: state.pending, lastSuccessAt: state.lastSuccessAt, lastError: state.lastError,
  };
}

/**
 * Copies a finished backup to the off-site bucket `BACKUP_S3_BUCKET` (under `BACKUP_S3_PREFIX`), signed with the
 * `S3_ENDPOINT` / `S3_REGION` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` settings. Returns the object key, or null
 * when no backup bucket is set. A backup holds password hashes and secrets, so it never goes to the media bucket
 * (`S3_BUCKET`), which must allow public reads.
 */
export async function copyBackupOffsite(
  fileName: string,
  options: { backupsDir?: string; env?: EnvConfig; fetchFn?: typeof fetch } = {}
): Promise<string | null> {
  const env = options.env ?? getEnvConfig();
  const bucket = env.BACKUP_S3_BUCKET;
  if (!bucket) return null;
  if (env.S3_BUCKET && bucket === env.S3_BUCKET) {
    throw new BackupError('BACKUP_BUCKET_PUBLIC', 'BACKUP_S3_BUCKET must be a private bucket, not the media bucket S3_BUCKET.', 400);
  }
  const fullPath = resolveBackupFilePath(fileName, options.backupsDir ?? getBackupsDir());
  if (!existsSync(fullPath)) throw new BackupError('BACKUP_NOT_FOUND', 'Backup file not found.', 404);
  const store = new S3StorageProvider(
    {
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      bucket,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
    options.fetchFn
  );
  const prefix = env.BACKUP_S3_PREFIX.replace(/^\/+/, '').replace(/\/*$/, '/').replace(/^\/$/, '');
  const key = `${prefix}${fileName}`;
  const backupsDir = options.backupsDir ?? getBackupsDir();
  try {
    // putObject itself retries a network error / 429 / 5xx twice; a longer outage is
    // recorded as pending below and retried by the scheduler, so the copy is not lost.
    await store.putObject(key, readFileSync(fullPath), fileName.endsWith('.db') ? 'application/vnd.sqlite3' : 'application/gzip');
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    const state = readOffsiteState(backupsDir);
    const prev = state.pending.find((x) => x.fileName === fileName);
    const attempts = (prev?.attempts ?? 0) + 1;
    const waitMs = Math.min(60 * 60 * 1000, 5 * 60 * 1000 * 2 ** Math.min(attempts - 1, 4));
    writeOffsiteState(backupsDir, {
      ...state, bucket, lastError: message,
      pending: [...state.pending.filter((x) => x.fileName !== fileName),
        { fileName, attempts, lastError: message, nextTryAt: new Date(Date.now() + waitMs).toISOString() }],
    });
    throw err;
  }
  const state = readOffsiteState(backupsDir);
  writeOffsiteState(backupsDir, {
    pending: state.pending.filter((x) => x.fileName !== fileName),
    lastSuccessAt: new Date().toISOString(), lastError: null, bucket,
  });
  return key;
}

/** Retries due pending offsite copies (hourly scheduler check). Local files are never touched. */
export async function retryPendingOffsiteBackups(
  options: { backupsDir?: string; env?: EnvConfig; fetchFn?: typeof fetch; nowMs?: number; now?: Date | number } = {}
): Promise<{ tried: number; cleared: number; pending: number }> {
  const backupsDir = options.backupsDir ?? getBackupsDir();
  const nowMs = options.nowMs ?? (options.now instanceof Date ? options.now.getTime() : options.now ?? Date.now());
  const state = readOffsiteState(backupsDir);
  let tried = 0;
  let cleared = 0;
  for (const entry of state.pending) {
    if (Date.parse(entry.nextTryAt) > nowMs) continue;
    if (!existsSync(join(backupsDir, entry.fileName))) {
      // The local copy is gone (pruned by hand); nothing left to send.
      const current = readOffsiteState(backupsDir);
      writeOffsiteState(backupsDir, { ...current, pending: current.pending.filter((e) => e.fileName !== entry.fileName) });
      cleared += 1;
      continue;
    }
    tried += 1;
    try {
      await copyBackupOffsite(entry.fileName, { backupsDir, env: options.env, fetchFn: options.fetchFn });
      cleared += 1;
    } catch {
      // copyBackupOffsite already recorded the new attempt and next try time.
    }
  }
  return { tried, cleared, pending: readOffsiteState(backupsDir).pending.length };
}

/** Where backups go and whether the schedule is keeping up. Names only, never values. */
export function backupDestinationHealth(
  ops: OpsSettings,
  options: { backupsDir?: string; env?: EnvConfig; now?: number } = {}
): BackupDestinationHealth {
  const env = options.env ?? getEnvConfig();
  const now = options.now ?? Date.now();
  const backupsDir = options.backupsDir ?? getBackupsDir();
  const items = listDatabaseBackups(backupsDir);
  let writable = false;
  for (const dir of [backupsDir, dirname(resolve(backupsDir))]) {
    try {
      accessSync(dir, constants.W_OK);
      writable = true;
      break;
    } catch {
      // try the parent; the folder is created with the first backup
    }
  }
  const newestAt = items[0]?.createdAt ?? null;
  const intervalMs = ops.backupIntervalHours * 3_600_000;
  const nextDueMs = newestAt && intervalMs > 0 ? Date.parse(newestAt) + intervalMs : null;
  const state = readOffsiteState(backupsDir);
  return {
    configured: Boolean(env.BACKUP_S3_BUCKET),
    bucket: env.BACKUP_S3_BUCKET || state.bucket,
    pending: state.pending, lastSuccessAt: state.lastSuccessAt, lastError: state.lastError,
    local: {
      writable,
      backupCount: items.length,
      totalBytes: items.reduce((sum, b) => sum + b.sizeBytes, 0),
      newestAt,
      oldestAt: items[items.length - 1]?.createdAt ?? null,
    },
    offsite: {
      configured: Boolean(env.BACKUP_S3_BUCKET),
      sameAsMediaBucket: Boolean(env.BACKUP_S3_BUCKET && env.S3_BUCKET && env.BACKUP_S3_BUCKET === env.S3_BUCKET),
    },
    schedule: {
      intervalHours: ops.backupIntervalHours,
      retentionCount: ops.backupRetentionCount,
      nextDueAt: nextDueMs !== null && Number.isFinite(nextDueMs) ? new Date(nextDueMs).toISOString() : null,
      overdue: intervalMs > 0 && (newestAt === null || now - Date.parse(newestAt) > 2 * intervalMs),
    },
  };
}

/** True when the newest backup in the folder (scheduled, manual or pre-update) is younger than `intervalMs`. */
function hasRecentBackup(backupsDir: string, intervalMs: number, now: number): boolean {
  const newest = listDatabaseBackups(backupsDir)[0];
  if (!newest) return false;
  return now - Date.parse(newest.createdAt) < intervalMs;
}

/**
 * Keeps one backup per `intervalMs`. It checks every `checkEveryMs` (at most hourly) and backs up when the newest backup
 * is older than the interval, so a server restarted every night still gets its daily backup (scan C1). The first check
 * runs `checkEveryMs` after start, capped at 5 minutes, to keep startup light.
 */
let lastVerifyAt = 0;
/** Verifies the newest backup at most once a day, so a backup that rotted on disk is noticed. */
async function verifyNewestOncePerDay(backupsDir: string): Promise<void> {
  if (Date.now() - lastVerifyAt < 24 * 60 * 60 * 1000) return;
  lastVerifyAt = Date.now();
  try {
    const { verifyLatestBackup } = await import('./logical-backup.js');
    const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
    await verifyLatestBackup(getDatabase(dbPath), { backupsDir });
  } catch (err) {
    backupLogger.error({ err }, 'Verifying the latest backup failed');
  }
}

/**
 * One scheduled-backup check/backup at a time in this process, across every
 * scheduler instance. The guard is taken synchronously, before any await:
 * it used to be set only after the settings read, so on PostgreSQL/MariaDB
 * (where that read is a network round trip) the next tick started a second
 * check, both saw no recent backup, the singleton lease is held by this same
 * process either way, and two backups were made.
 */
let backupCheckRunning = false;

export function startBackupScheduler(
  intervalMs: number = 24 * 60 * 60 * 1000,
  maxRetained: number = 10,
  checkEveryMs: number = Math.min(intervalMs, 60 * 60 * 1000)
): () => void {
  const check = (): void => {
    if (backupCheckRunning) return;
    backupCheckRunning = true;
    void (async () => {
    // Held until the backup chain finishes; released by the finally below on
    // every path that does not hand off to that chain.
    let handedOff = false;
    try {
      const baseDir = getSiteDir();
      if (!existsSync(join(baseDir, 'data', 'installed.lock'))) return;
      const backupsDir = getBackupsDir(baseDir);
      const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
      const conn = getDatabase(dbPath);
      // The owner's Settings choices win over the built-in defaults above, and
      // are re-read every check so a change applies without a restart. A read
      // failure keeps the defaults rather than stopping backups.
      const ops = await readOpsSettings(conn.db).catch(() => null);
      const effectiveIntervalMs = ops ? ops.backupIntervalHours * 3_600_000 : intervalMs;
      const effectiveMaxRetained = ops ? ops.backupRetentionCount : maxRetained;
      if (effectiveIntervalMs <= 0 || hasRecentBackup(backupsDir, effectiveIntervalMs, Date.now())) {
        void verifyNewestOncePerDay(backupsDir);
        // A failed offsite copy is retried on this hourly check, not with tomorrow's backup.
        void retryPendingOffsiteBackups({ backupsDir }).catch((err: unknown) => {
          backupLogger.error({ err }, 'Retrying pending offsite backup copies failed');
        });
        return;
      }
      handedOff = true;
      // With several servers only the lease holder backs up.
      void holdsSingletonLease()
        .then(async (leader) => {
          if (!leader) return;
          // A backup may have landed while the lease/settings reads were in
          // flight (manual backup, another scheduler): never make a second one.
          if (hasRecentBackup(backupsDir, effectiveIntervalMs, Date.now())) return;
          const { createSiteBackup } = await import('./logical-backup.js');
          const { verifyLatestBackup } = await import('./logical-backup.js');
          // No maxRetained here: that prunes to the newest N inside
          // createSiteBackup and would delete the weekly/monthly depth
          // before GFS retention could keep it. Scheduled retention is GFS
          // (7 daily / 4 weekly / 6 monthly) within the owner's cap.
          const info = await createSiteBackup(conn, { backupsDir });
          try {
            pruneBackupsGfs(backupsDir, DEFAULT_GFS_POLICY, Date.now(), effectiveMaxRetained, info.fileName);
          } catch (err) {
            // The backup itself is made; a pruning failure must not skip
            // verification or the offsite copy.
            backupLogger.error({ err }, 'Pruning old backups after the scheduled backup failed');
          }
          // a backup that cannot be restored is worse than none: check the new one and tell the admins
          await verifyLatestBackup(conn, { backupsDir });
          // The local copy is made; a failed upload is recorded pending and retried hourly.
          await copyBackupOffsite(info.fileName, { backupsDir }).catch((err: unknown) => {
            backupLogger.error({ err }, 'Copying the backup to BACKUP_S3_BUCKET failed');
          });
        })
        .catch(async (err: unknown) => {
          backupLogger.error({ err }, 'Automated database backup failed');
          // Bell + email per preference for everyone who manages settings (tasks 79/80).
          try {
            const { notify, userIdsWithPermission } = await import('../notifications/notification-service.js');
            const userIds = await userIdsWithPermission(conn.db, 'settings:manage');
            await notify(conn.db, {
              userIds,
              category: 'system',
              title: 'Automated backup failed',
              body: `The scheduled backup did not finish: ${err instanceof Error ? err.message.slice(0, 300) : 'unknown error'}. Check Admin → Tools → Backups.`,
              link: '/admin/tools?tab=backups',
            });
          } catch {
            // The log line above stands; a failed notice must not break the scheduler.
          }
        })
        .finally(() => {
          backupCheckRunning = false;
        });
    } catch {
      // Ignore if DB is not yet initialized
    } finally {
      if (!handedOff) backupCheckRunning = false;
    }
    })();
  };

  const first = setTimeout(check, Math.min(checkEveryMs, 5 * 60 * 1000));
  const timer = setInterval(check, checkEveryMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
