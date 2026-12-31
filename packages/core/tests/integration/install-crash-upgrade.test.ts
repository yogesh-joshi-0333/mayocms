import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect } from 'vitest';
import { runMigrations, latestMigrationTime } from '../../src/server/db/migrate.js';
import { seedInitialDatabase } from '../../src/server/services/installer/seeder.js';
import * as schema from '../../src/server/db/schema.js';
import { itSqliteOnly } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '../../src/server/db/migrations');
const SEED = {
  siteTitle: 'Crash Test',
  adminUsername: 'admin',
  adminEmail: 'admin@example.com',
  adminPassword: 'CorrectHorse-Battery-9',
};

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mayo-install-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function open(file: string) {
  const sqlite = new Database(join(dir, file));
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

/** A copy of the migrations folder that stops after `count` entries (an older release). */
function migrationsUpTo(count: number): string {
  const copy = join(dir, `migrations-${count}`);
  cpSync(MIGRATIONS, copy, { recursive: true });
  const journalPath = join(copy, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return copy;
}

describe('install interrupted and run again (INS-IDEM-001)', () => {
  itSqliteOnly('re-running migrate + seed after a kill leaves one role set and no duplicate tables', async () => {
    const { sqlite, db } = open('mayo.db');
    // Killed right after migrate, before seed: only migrations ran. A second pass must be harmless.
    runMigrations(db);
    runMigrations(db);
    await seedInitialDatabase(db, SEED);
    const roles = sqlite.prepare('SELECT count(*) AS n FROM roles').get() as { n: number };
    const perms = sqlite.prepare('SELECT count(*) AS n FROM role_permissions').get() as { n: number };

    // Killed after seed, before installed.lock: the whole install runs again.
    runMigrations(db);
    await seedInitialDatabase(db, SEED);
    expect((sqlite.prepare('SELECT count(*) AS n FROM roles').get() as { n: number }).n).toBe(roles.n);
    expect((sqlite.prepare('SELECT count(*) AS n FROM role_permissions').get() as { n: number }).n).toBe(perms.n);
    const admins = sqlite.prepare("SELECT count(*) AS n FROM users WHERE role_id = 'super-admin'").get() as { n: number };
    expect(admins.n).toBeGreaterThanOrEqual(1);
    sqlite.close();
  });
});

describe('upgrade from the previous release (CI gate for a broken migration)', () => {
  const total = (JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] }).entries.length;

  itSqliteOnly('a database made by the previous schema keeps its content and reaches the latest schema', async () => {
    const { sqlite, db } = open('old.db');
    runMigrations(db, migrationsUpTo(total - 1));
    // The seeder writes with today's schema, so if the old media_assets table lacks the folder_id column (added by an
    // earlier migration), give it that column while seeding, then take it away again so the real migration still has to add it.
    const hasFolderId = (sqlite.prepare('PRAGMA table_info(media_assets)').all() as Array<{ name: string }>).some((column) => column.name === 'folder_id');
    if (!hasFolderId) sqlite.exec('ALTER TABLE media_assets ADD COLUMN folder_id text');
    // Same shim for posts.embeds_click_to_load (migration 0027): seed with it, then
    // drop it so the real migration still has to add it.
    const hasEmbedsClickToLoad = (sqlite.prepare('PRAGMA table_info(posts)').all() as Array<{ name: string }>).some((column) => column.name === 'embeds_click_to_load');
    if (!hasEmbedsClickToLoad) sqlite.exec('ALTER TABLE posts ADD COLUMN embeds_click_to_load integer');
    // Same shim for menu_order (migration 0042, the newest): seed with it, then
    // drop it so the real migration still has to add it.
    const menuOrderTables = ['posts', 'terms'].filter(
      (table) => !(sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((column) => column.name === 'menu_order')
    );
    for (const table of menuOrderTables) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN menu_order integer DEFAULT 0 NOT NULL`);
    await seedInitialDatabase(db, SEED);
    if (!hasFolderId) sqlite.exec('ALTER TABLE media_assets DROP COLUMN folder_id');
    if (!hasEmbedsClickToLoad) sqlite.exec('ALTER TABLE posts DROP COLUMN embeds_click_to_load');
    for (const table of menuOrderTables) sqlite.exec(`ALTER TABLE ${table} DROP COLUMN menu_order`);
    const before = sqlite.prepare('SELECT count(*) AS n FROM posts').get() as { n: number };
    const settingsBefore = sqlite.prepare("SELECT value FROM site_settings WHERE key = 'site_title'").get() as { value: string };

    expect(() => runMigrations(db)).not.toThrow();

    expect((sqlite.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n).toBe(before.n);
    expect((sqlite.prepare("SELECT value FROM site_settings WHERE key = 'site_title'").get() as { value: string }).value).toBe(settingsBefore.value);
    const last = sqlite.prepare('SELECT max(created_at) AS last FROM "__drizzle_migrations"').get() as { last: number };
    expect(last.last).toBe(latestMigrationTime());
    sqlite.close();
  });

  itSqliteOnly('every release step upgrades cleanly from each earlier schema, one migration at a time', async () => {
    const { sqlite, db } = open('chain.db');
    for (let n = 1; n <= total; n++) runMigrations(db, migrationsUpTo(n));
    await seedInitialDatabase(db, SEED);
    const last = sqlite.prepare('SELECT max(created_at) AS last FROM "__drizzle_migrations"').get() as { last: number };
    expect(last.last).toBe(latestMigrationTime());
    sqlite.close();
  });
});
