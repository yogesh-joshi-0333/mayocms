import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { MigrationStateError, rollbackLastMigration, runDialectMigrations } from '../../src/server/db/migrate.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

describe.skipIf(!onSqlite)('migration state and downgrade guard (DB-MIG-002)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-migstate-'));
    delete process.env.MAYO_MIGRATION_RECOVERED;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('records ok after a clean run and is a no-op on the next boot', async () => {
    const conn = createDatabase(join(dir, 'a.db'));
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    const row = requireSqlite(conn).prepare('SELECT status FROM mayo_migration_state WHERE id = 1').get() as { status: string };
    expect(row.status).toBe('ok');
    conn.close();
  });

  it('refuses to boot after a failed migration until recovery is confirmed', async () => {
    const conn = createDatabase(join(dir, 'b.db'));
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    requireSqlite(conn).prepare("UPDATE mayo_migration_state SET status = 'failed', detail = 'boom' WHERE id = 1").run();
    await expect(runDialectMigrations(conn, { sqlite: MIGRATIONS })).rejects.toMatchObject({ code: 'MIGRATION_FAILED' });
    await expect(runDialectMigrations(conn, { sqlite: MIGRATIONS })).rejects.toThrow(/db:restore/);
    process.env.MAYO_MIGRATION_RECOVERED = '1';
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    const row = requireSqlite(conn).prepare('SELECT status FROM mayo_migration_state WHERE id = 1').get() as { status: string };
    expect(row.status).toBe('ok');
    conn.close();
  });

  it('refuses a database that is newer than this build', async () => {
    const conn = createDatabase(join(dir, 'c.db'));
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    const old = join(dir, 'old');
    cpSync(MIGRATIONS, old, { recursive: true });
    const jp = join(old, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(jp, 'utf8')) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, -1);
    writeFileSync(jp, JSON.stringify(journal));
    const err = await runDialectMigrations(conn, { sqlite: old }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationStateError);
    expect((err as MigrationStateError).code).toBe('DATABASE_NEWER');
    conn.close();
  });

  it('marks the state failed when a migration throws', async () => {
    const bad = join(dir, 'bad');
    cpSync(MIGRATIONS, bad, { recursive: true });
    const jp = join(bad, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(jp, 'utf8')) as { entries: Array<{ tag: string }> };
    const last = journal.entries[journal.entries.length - 1]!.tag;
    writeFileSync(join(bad, `${last}.sql`), 'THIS IS NOT SQL;');
    const conn = createDatabase(join(dir, 'd.db'));
    await expect(runDialectMigrations(conn, { sqlite: bad })).rejects.toThrow();
    const row = requireSqlite(conn).prepare('SELECT status FROM mayo_migration_state WHERE id = 1').get() as { status: string };
    expect(row.status).toBe('failed');
    conn.close();
  });
});

describe.skipIf(!onSqlite)('db:rollback only undoes a migration that ships a down file', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-migdown-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function lastTag(folder: string): string {
    const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ tag: string }> };
    return journal.entries[journal.entries.length - 1]!.tag;
  }

  it('refuses when the newest migration has no down file and changes nothing', async () => {
    const conn = createDatabase(join(dir, 'a.db'));
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    const before = (requireSqlite(conn).prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
    const err = await rollbackLastMigration(conn, { sqlite: MIGRATIONS }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationStateError);
    expect((err as MigrationStateError).code).toBe('NO_DOWN_MIGRATION');
    const after = (requireSqlite(conn).prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
    expect(after).toBe(before);
    conn.close();
  });

  it('undoes the newest migration when a down file exists, and it can be applied again', async () => {
    const folder = join(dir, 'm');
    cpSync(MIGRATIONS, folder, { recursive: true });
    // The down file must undo the newest migration (0043_schema_parity);
    // update this fixture when a newer migration lands.
    writeFileSync(join(folder, `${lastTag(folder)}.down.sql`), 'PRAGMA legacy_alter_table = ON;--> statement-breakpoint\nALTER TABLE `site_settings` RENAME TO `__site_settings_before_down`;--> statement-breakpoint\nCREATE TABLE `site_settings` (`key` text PRIMARY KEY NOT NULL, `value` text NOT NULL, `is_public` integer DEFAULT true NOT NULL, `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL);--> statement-breakpoint\nINSERT INTO `site_settings` (`key`, `value`, `is_public`, `updated_at`) SELECT `key`, `value`, `is_public`, `updated_at` FROM `__site_settings_before_down`;--> statement-breakpoint\nDROP TABLE `__site_settings_before_down`;--> statement-breakpoint\nPRAGMA legacy_alter_table = OFF;');
    const conn = createDatabase(join(dir, 'b.db'));
    await runDialectMigrations(conn, { sqlite: folder });
    const undone = await rollbackLastMigration(conn, { sqlite: folder });
    expect(undone).toBe(lastTag(folder));
    const sqlite = requireSqlite(conn);
    const isPublicDefault = () =>
      (sqlite.prepare("PRAGMA table_info(site_settings)").all() as Array<{ name: string; dflt_value: string | null }>).find((c) => c.name === 'is_public')?.dflt_value;
    expect(isPublicDefault()).toBe('true');
    expect((sqlite.prepare('SELECT status FROM mayo_migration_state WHERE id = 1').get() as { status: string }).status).toBe('ok');
    await runDialectMigrations(conn, { sqlite: folder });
    expect(isPublicDefault()).toBe('false');
    conn.close();
  });
});
