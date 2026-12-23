import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, createDatabase, getDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { isIndexingAllowed } from '../../src/server/services/content/search-visibility.js';
import { BackupError, restoreDatabaseBackup } from '../../src/server/services/db/backup-service.js';
import { onSqlite } from '../helpers/dialect.js';

// Scan A7: restoring a SQLite backup made by an older Mayo must bring its schema up to date,
// a backup from a newer Mayo must be refused, and no cache may keep serving the old database.
const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

interface Journal { entries: Array<{ when: number; tag: string }> }

function migratedDb(path: string, folder = MIGRATIONS): void {
  const conn = createDatabase(path);
  runMigrations(conn.db, folder);
  conn.close();
}

function setSetting(path: string, key: string, value: string): void {
  const conn = createDatabase(path);
  requireSqlite(conn).prepare('INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  conn.close();
}

describe.skipIf(!onSqlite)('restore of a SQLite backup (scan A7)', () => {
  let dir: string;
  let dbPath: string;
  let backupsDir: string;
  let prevDbPath: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-restore-migrate-'));
    dbPath = join(dir, 'data', 'mayo.db');
    backupsDir = join(dir, 'data', 'backups');
    mkdirSync(backupsDir, { recursive: true });
    prevDbPath = process.env.DATABASE_PATH;
    process.env.DATABASE_PATH = dbPath;
    closeDatabase();
    migratedDb(dbPath);
  });

  afterEach(() => {
    closeDatabase();
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it('runs the missing migrations on a backup made by an older Mayo', async () => {
    // An "older Mayo": the same migrations without the newest one.
    const oldFolder = join(dir, 'old-migrations');
    cpSync(MIGRATIONS, oldFolder, { recursive: true });
    const journalPath = join(oldFolder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as Journal;
    const total = journal.entries.length;
    journal.entries = journal.entries.slice(0, -1);
    writeFileSync(journalPath, JSON.stringify(journal));
    migratedDb(join(backupsDir, 'old-site.db'), oldFolder);

    await restoreDatabaseBackup({ fileName: 'old-site.db', dbPath, backupsDir });

    const applied = requireSqlite(getDatabase(dbPath)).prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number };
    expect(applied.n).toBe(total);
  });

  it('refuses a backup made by a newer Mayo and leaves the site alone', async () => {
    const newer = join(backupsDir, 'newer-site.db');
    migratedDb(newer);
    const conn = createDatabase(newer);
    requireSqlite(conn).prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run('future', Date.now() + 365 * 86_400_000);
    conn.close();
    setSetting(dbPath, 'site_title', 'Live site');

    const err = await restoreDatabaseBackup({ fileName: 'newer-site.db', dbPath, backupsDir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackupError);
    expect((err as BackupError).code).toBe('BACKUP_TOO_NEW');

    const row = requireSqlite(getDatabase(dbPath)).prepare("SELECT value FROM site_settings WHERE key = 'site_title'").get() as { value: string };
    expect(row.value).toBe('Live site');
  });

  it('forgets cached settings of the replaced database', async () => {
    migratedDb(join(backupsDir, 'public-site.db'));
    setSetting(join(backupsDir, 'public-site.db'), 'blog_public', 'true');
    setSetting(dbPath, 'blog_public', 'false');
    expect(await isIndexingAllowed()).toBe(false); // now cached

    await restoreDatabaseBackup({ fileName: 'public-site.db', dbPath, backupsDir });

    expect(await isIndexingAllowed()).toBe(true);
  });
});
