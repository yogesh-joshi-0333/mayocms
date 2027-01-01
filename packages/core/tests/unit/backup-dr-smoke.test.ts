import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { closeDatabase, createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createDatabaseBackup, listDatabaseBackups, restoreDatabaseBackup } from '../../src/server/services/db/backup-service.js';
import { createBackupBundle, checkBackupBundle, restoreBackupBundle } from '../../src/server/services/db/backup-bundle.js';
import { onSqlite } from '../helpers/dialect.js';

// Task 166: the disaster-recovery runbook (docs/disaster-recovery.md) as an automated smoke.
// A real site is backed up into a passphrase-locked full-site bundle, the site folder is
// then lost, and the bundle alone brings back the database row and the uploaded file.
// The restore half is timed against a small-machine budget far inside the 30-minute RTO;
// a row written after the backup must be gone afterwards (that gap is the RPO).
describe.skipIf(!onSqlite)('disaster recovery smoke (166)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mayo-dr-smoke-'));
    closeDatabase();
  });
  afterEach(() => {
    closeDatabase();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a locked bundle alone restores a lost site: database row and upload come back', async () => {
    const site = join(root, 'site');
    const dbPath = join(site, 'data', 'mayo.db');
    const backupsDir = join(site, 'data', 'backups');
    mkdirSync(join(site, 'uploads'), { recursive: true });
    writeFileSync(join(site, 'uploads', 'photo.txt'), 'picture-bytes');

    const conn = createDatabase(dbPath);
    runMigrations(conn.db);
    requireSqlite(conn).prepare("INSERT INTO site_settings (key, value) VALUES ('dr-marker', 'before-backup')").run();
    const made = await createDatabaseBackup({ sqlite: requireSqlite(conn), backupsDir });
    // Written after the backup: inside the RPO gap, so it must not come back.
    requireSqlite(conn).prepare("INSERT INTO site_settings (key, value) VALUES ('dr-after', 'lost')").run();
    conn.close();
    closeDatabase();

    const bundle = join(root, 'bundle');
    await createBackupBundle({
      siteDir: site,
      outDir: bundle,
      databaseBackup: join(backupsDir, made.fileName),
      passphrase: 'dr-smoke-passphrase',
    });
    expect((await checkBackupBundle(bundle)).encrypted).toBe(true);

    // The server is lost; only the bundle survives.
    rmSync(site, { recursive: true, force: true });
    expect(existsSync(site)).toBe(false);

    const started = Date.now();
    const restoredDb = join(root, 'restored.db');
    const res = await restoreBackupBundle({
      bundleDir: bundle,
      siteDir: site,
      databaseDest: restoredDb,
      passphrase: 'dr-smoke-passphrase',
    });
    expect(res.files).toBeGreaterThan(0);
    expect(readFileSync(join(site, 'uploads', 'photo.txt'), 'utf8')).toBe('picture-bytes');

    mkdirSync(backupsDir, { recursive: true });
    writeFileSync(join(backupsDir, 'mayo-backup-dr.db'), readFileSync(restoredDb));
    await restoreDatabaseBackup({ fileName: 'mayo-backup-dr.db', dbPath, backupsDir });
    const elapsedMs = Date.now() - started;
    // Runbook RTO target is 30 minutes on a fresh machine; this tiny site must be far inside it.
    expect(elapsedMs).toBeLessThan(5 * 60 * 1000);

    const back = createDatabase(dbPath);
    const rows = requireSqlite(back)
      .prepare("SELECT key, value FROM site_settings WHERE key LIKE 'dr-%' ORDER BY key")
      .all() as Array<{ key: string; value: string }>;
    expect(rows).toEqual([{ key: 'dr-marker', value: 'before-backup' }]);
    back.close();
  }, 60_000);

  it('a backup that fails verification leaves no file behind to look like the newest backup', async () => {
    const backupsDir = join(root, 'backups');
    const garbage = {
      backup: async (dest: string) => {
        writeFileSync(dest, 'not a database');
      },
    } as unknown as Database.Database;
    await expect(createDatabaseBackup({ sqlite: garbage, backupsDir })).rejects.toMatchObject({ code: 'BACKUP_CORRUPT' });
    expect(listDatabaseBackups(backupsDir)).toEqual([]);
    expect(readdirSync(backupsDir)).toEqual([]);
  });

  it('a backup that dies part-way leaves no partial file behind', async () => {
    const backupsDir = join(root, 'backups');
    const dying = {
      backup: async (dest: string) => {
        writeFileSync(dest, 'partial');
        throw new Error('disk full');
      },
    } as unknown as Database.Database;
    await expect(createDatabaseBackup({ sqlite: dying, backupsDir })).rejects.toThrow('disk full');
    expect(listDatabaseBackups(backupsDir)).toEqual([]);
    expect(readdirSync(backupsDir)).toEqual([]);
  });
});
