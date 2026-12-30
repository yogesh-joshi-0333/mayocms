/**
 * @module services/db/backup-service.ts
 * @description Online SQLite backup, integrity verification, retention pruning,
 * and rollback-safe restoration using better-sqlite3's native backup API.
 * PostgreSQL/MySQL sites get logical `*.json.gz` backups (logical-backup.ts); both kinds share this folder,
 * listing, pruning and file-name rules.
 */

import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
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
      err instanceof Error ? err.message : 'Unable to open backup as SQLite database.',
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

export function listDatabaseBackups(backupsDir: string = getBackupsDir()): BackupInfo[] {
  if (!existsSync(backupsDir)) return [];

  const entries = readdirSync(backupsDir, { withFileTypes: true });
  const items: BackupInfo[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !SAFE_BACKUP_FILENAME_RE.test(entry.name)) continue;
    const stats = statSync(join(backupsDir, entry.name));
    items.push({
      fileName: entry.name,
      sizeBytes: stats.size,
      createdAt: stats.mtime.toISOString(),
    });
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

export function pruneOldBackups(backupsDir: string, maxRetained: number): number {
  if (maxRetained <= 0) return 0;
  const items = listDatabaseBackups(backupsDir);
  if (items.length <= maxRetained) return 0;

  const keep = backupsNeededByUpdateSnapshots(backupsDir);
  let deleted = 0;
  for (const old of items.slice(maxRetained)) {
    if (keep.has(old.fileName)) continue;
    try {
      rmSync(resolveBackupFilePath(old.fileName, backupsDir), { force: true });
      deleted += 1;
    } catch {
      // Best-effort pruning
    }
  }
  return deleted;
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

  await options.sqlite.backup(destPath);
  verifySqliteBackupIntegrity(destPath);

  if (options.maxRetained && options.maxRetained > 0) {
    pruneOldBackups(backupsDir, options.maxRetained);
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
  rmSync(fullPath, { force: true });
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
  await store.putObject(key, readFileSync(fullPath), fileName.endsWith('.db') ? 'application/vnd.sqlite3' : 'application/gzip');
  return key;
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

export function startBackupScheduler(
  intervalMs: number = 24 * 60 * 60 * 1000,
  maxRetained: number = 10,
  checkEveryMs: number = Math.min(intervalMs, 60 * 60 * 1000)
): () => void {
  let running = false;
  const check = (): void => {
    if (running) return;
    try {
      const baseDir = getSiteDir();
      if (!existsSync(join(baseDir, 'data', 'installed.lock'))) return;
      const backupsDir = getBackupsDir(baseDir);
      if (hasRecentBackup(backupsDir, intervalMs, Date.now())) {
        void verifyNewestOncePerDay(backupsDir);
        return;
      }
      const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
      const conn = getDatabase(dbPath);
      running = true;
      // With several servers only the lease holder backs up.
      void holdsSingletonLease()
        .then(async (leader) => {
          if (!leader) return;
          const { createSiteBackup } = await import('./logical-backup.js');
          const { verifyLatestBackup } = await import('./logical-backup.js');
          const info = await createSiteBackup(conn, { backupsDir, maxRetained });
          // a backup that cannot be restored is worse than none: check the new one and tell the admins
          await verifyLatestBackup(conn, { backupsDir });
          // The local copy is made; a failed upload is logged and tried again with the next backup.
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
              link: '/admin/tools',
            });
          } catch {
            // The log line above stands; a failed notice must not break the scheduler.
          }
        })
        .finally(() => {
          running = false;
        });
    } catch {
      // Ignore if DB is not yet initialized
    }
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
