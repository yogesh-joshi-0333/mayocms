import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { getDbDiagnostics } from '../../src/server/services/db/db-diagnostics.js';
import { onSqlite } from '../helpers/dialect.js';

describe.skipIf(!onSqlite)('database diagnostics (#154)', () => {
  let dir: string;
  let dbPath: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-dbdiag-'));
    dbPath = join(dir, 'data', 'mayo.db');
    mkdirSync(join(dir, 'data'), { recursive: true });
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = dbPath;
    await runDialectMigrations(getDatabase(dbPath));
  });
  afterAll(() => {
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports engine, version, speed, settings and counts', async () => {
    const d = await getDbDiagnostics(getDatabase(dbPath), { DATABASE_POOL_MAX: '7', DATABASE_LOG_SLOW_MS: '250', DATABASE_SSL: 'verify' });
    expect(d.dialect).toBe('sqlite');
    expect(d.ok).toBe(true);
    expect(d.version).toMatch(/^\d+\.\d+/);
    expect(d.latencyMs).toBeGreaterThanOrEqual(0);
    expect(d.pool).toMatchObject({ max: 7, ssl: 'verified' });
    expect(d.slowQueryMs).toBe(250);
    expect(d.tables.map((t) => t.name)).toEqual(['users', 'posts', 'media_assets', 'background_jobs', 'audit_log']);
    expect(d.tables.every((t) => typeof t.rows === 'number')).toBe(true);
  });

  it('still answers with a wrong setting, and never shows the connection URL', async () => {
    const d = await getDbDiagnostics(getDatabase(dbPath), { DATABASE_POOL_MAX: 'abc', DATABASE_URL: 'postgres://u:secretpw@h/db' });
    expect(d.pool).toBeNull();
    expect(JSON.stringify(d)).not.toContain('secretpw');
  });
});
