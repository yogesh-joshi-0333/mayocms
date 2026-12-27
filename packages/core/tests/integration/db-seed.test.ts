import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { listSiteSeeders } from '../../src/server/services/db/site-seeders.js';
import { onSqlite } from '../helpers/dialect.js';

// Seeder SQL here is SQLite; the runner's MySQL and PostgreSQL paths are the same code shape.
describe.skipIf(!onSqlite)('db:seed and make:seed (#154)', () => {
  let dir: string;
  let dbPath: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, env: process.env.NODE_ENV };

  const rows = () =>
    (getDatabase(dbPath).sqlite!.prepare('SELECT n FROM seed_things ORDER BY rowid').all() as Array<{ n: number }>).map((r) => r.n);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-seed-'));
    dbPath = join(dir, 'data', 'mayo.db');
    mkdirSync(join(dir, 'data'), { recursive: true });
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = dbPath;
    await runDialectMigrations(getDatabase(dbPath));
  });
  afterAll(() => {
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
    if (prev.env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev.env;
    for (const k of ['MAYO_SITE_DIR', 'DATABASE_PATH'] as const) if (process.env[k] === undefined) delete process.env[k];
    rmSync(dir, { recursive: true, force: true });
  });

  it('make:seed writes a stamped file and refuses a bad name', async () => {
    expect(await runCli(['make:seed', 'sample_things'], { baseDir: dir, dbPath })).toMatch(/Created .*seeders/);
    const files = readdirSync(join(dir, 'seeders'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{14}_sample_things\.sql$/);
    await expect(runCli(['make:seed', 'Bad Name'], { baseDir: dir, dbPath })).rejects.toThrow(/Invalid name/);
  });

  it('runs seeders in order, again without harm, and one by name', async () => {
    const seeders = join(dir, 'seeders');
    for (const f of readdirSync(seeders)) rmSync(join(seeders, f));
    writeFileSync(join(seeders, '1_table.sql'), 'CREATE TABLE IF NOT EXISTS seed_things (n INTEGER); DELETE FROM seed_things; INSERT INTO seed_things (n) VALUES (1);');
    writeFileSync(join(seeders, '2_more.sql'), 'INSERT INTO seed_things (n) VALUES (2);');
    expect(listSiteSeeders(seeders)).toEqual(['1_table.sql', '2_more.sql']);
    expect(await runCli(['db:seed'], { baseDir: dir, dbPath })).toContain('1_table.sql, 2_more.sql');
    expect(rows()).toEqual([1, 2]);
    expect(await runCli(['db:seed', 'more'], { baseDir: dir, dbPath })).toContain('2_more.sql');
    expect(rows()).toEqual([1, 2, 2]);
    await expect(runCli(['db:seed', 'nope'], { baseDir: dir, dbPath })).rejects.toThrow(/No seeder named/);
  });

  it('rolls a failing seeder back and names it', async () => {
    const seeders = join(dir, 'seeders');
    writeFileSync(join(seeders, '3_bad.sql'), 'INSERT INTO seed_things (n) VALUES (99); INSERT INTO no_such_table VALUES (1);');
    await expect(runCli(['db:seed', '3_bad'], { baseDir: dir, dbPath })).rejects.toThrow(/Seeder 3_bad\.sql failed and was rolled back/);
    expect(rows()).not.toContain(99);
    rmSync(join(seeders, '3_bad.sql'));
  });

  it('is refused on a live site unless --force', async () => {
    process.env.NODE_ENV = 'production';
    try {
      await expect(runCli(['db:seed'], { baseDir: dir, dbPath })).rejects.toThrow(/refused when NODE_ENV=production/);
      expect(await runCli(['db:seed', '--force'], { baseDir: dir, dbPath })).toContain('Seeders run');
    } finally {
      delete process.env.NODE_ENV;
    }
  });

  it('says so when there are no seeders', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'mayo-seed-empty-'));
    try {
      expect(await runCli(['db:seed'], { baseDir: empty, dbPath })).toMatch(/No seeders found/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    expect(readFileSync(join(dir, 'seeders', '1_table.sql'), 'utf8')).toContain('seed_things');
  });
});
