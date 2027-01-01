import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import {
  createDatabaseBackup, deleteDatabaseBackup, listDatabaseBackups, planBackupPrune, verifySqliteBackupIntegrity,
} from '../../src/server/services/db/backup-service.js';

describe('backups of a site folder that was copied', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mayo-backup-copied-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // Copying a folder gives every file the time of the copy, so only the stamp in the name still tells the real date.
  const put = (name: string) => writeFileSync(join(dir, name), 'x');

  it('shows and sorts by the date the backup was made, not the date the file was copied', () => {
    put('mayo-backup-2026-03-02T10-00-00-500Z-aaaaaa.db');
    put('mayo-backup-2026-03-02T10-00-00-900Z-bbbbbb.db');
    put('mayo-backup-2026-01-01T10-00-00-000Z-cccccc.db');
    expect(listDatabaseBackups(dir).map((b) => b.createdAt)).toEqual([
      '2026-03-02T10:00:00.900Z', '2026-03-02T10:00:00.500Z', '2026-01-01T10:00:00.000Z',
    ]);
  });

  it('safety backups do not use up the number of backups to keep', () => {
    put('mayo-backup-2026-03-01T10-00-00-000Z-aaaaaa.db');
    put('mayo-backup-2026-03-02T10-00-00-000Z-bbbbbb.db');
    put('mayo-backup-2026-03-03T10-00-00-000Z-cccccc.db');
    for (const day of ['04', '05', '06']) put(`pre-restore-2026-03-${day}T10-00-00-000Z-dddddd.db`);
    const plan = planBackupPrune(dir, { keepCount: 2 });
    expect(plan.kept.map((b) => b.fileName.slice(12, 22))).toEqual(['2026-03-03', '2026-03-02']);
    expect(plan.candidates.map((b) => b.fileName.slice(12, 22))).toEqual(['2026-03-01']);
    expect(plan.protected).toHaveLength(3);
  });

  it('a backup is one file: looking at it leaves nothing beside it, and deleting removes old side files', async () => {
    const live = createDatabase(join(dir, 'live', 'mayo.db'));
    try {
      runMigrations(live.db);
      const backups = join(dir, 'backups');
      const made = await createDatabaseBackup({ sqlite: live.sqlite, backupsDir: backups });
      verifySqliteBackupIntegrity(join(backups, made.fileName));
      expect(readdirSync(backups)).toEqual([made.fileName]);
      writeFileSync(join(backups, `${made.fileName}-wal`), '');
      writeFileSync(join(backups, `${made.fileName}-shm`), '');
      deleteDatabaseBackup(made.fileName, backups);
      expect(readdirSync(backups)).toEqual([]);
    } finally {
      live.sqlite.close();
    }
  });
});
