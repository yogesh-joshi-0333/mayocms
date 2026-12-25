import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createSiteBackup, restoreSiteBackup, verifyLatestBackup } from '../../src/server/services/db/logical-backup.js';
import { onSqlite } from '../helpers/dialect.js';

// #103: a dry-run restore changes nothing, and a corrupt newest backup is reported.
describe.skipIf(!onSqlite)('backup dry-run and verify (#103)', () => {
  let dir: string;
  let dbPath: string;
  let backupsDir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-backup-verify-'));
    dbPath = join(dir, 'mayo.db');
    backupsDir = join(dir, 'backups');
    mkdirSync(backupsDir, { recursive: true });
    closeDatabase();
  });
  afterEach(() => {
    closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dryRun reports on a good backup and leaves the database file untouched', async () => {
    const conn = createDatabase(dbPath);
    runMigrations(conn.db);
    const info = await createSiteBackup(conn, { backupsDir });
    requireSqlite(conn).prepare("INSERT INTO site_settings (key, value) VALUES ('after', 'backup')").run();
    requireSqlite(conn).pragma('wal_checkpoint(TRUNCATE)');
    const before = readFileSync(dbPath);
    const result = await restoreSiteBackup(conn, { fileName: info.fileName, dbPath, backupsDir, dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.report?.format).toBe('sqlite');
    expect(result.safetyBackup).toBeNull();
    expect(requireSqlite(conn).prepare("SELECT value FROM site_settings WHERE key = 'after'").get()).toEqual({ value: 'backup' });
    expect(readFileSync(dbPath).equals(before)).toBe(true);
    conn.close();
  });

  it('dryRun rejects a corrupt backup', async () => {
    const conn = createDatabase(dbPath);
    runMigrations(conn.db);
    writeFileSync(join(backupsDir, 'mayo-backup-bad.db'), 'not a database');
    await expect(restoreSiteBackup(conn, { fileName: 'mayo-backup-bad.db', dbPath, backupsDir, dryRun: true })).rejects.toMatchObject({ code: 'BACKUP_CORRUPT' });
    conn.close();
  });

  it('verifyLatestBackup flags a corrupt newest backup and passes a good one', async () => {
    const conn = createDatabase(dbPath);
    runMigrations(conn.db);
    expect(await verifyLatestBackup(conn, { backupsDir })).toEqual({ ok: true, fileName: null });
    const good = await createSiteBackup(conn, { backupsDir });
    expect(await verifyLatestBackup(conn, { backupsDir })).toMatchObject({ ok: true, fileName: good.fileName });
    copyFileSync(join(backupsDir, good.fileName), join(dir, 'x'));
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(join(backupsDir, 'mayo-backup-zzz-corrupt.db'), 'garbage');
    const bad = await verifyLatestBackup(conn, { backupsDir });
    expect(bad.ok).toBe(false);
    expect(bad.fileName).toBe('mayo-backup-zzz-corrupt.db');
    conn.close();
  });
});
