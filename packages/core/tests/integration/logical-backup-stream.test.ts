import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { createLogicalBackup, restoreLogicalBackup } from '../../src/server/services/db/logical-backup.js';

// Backups are written and restored a batch of rows at a time, so a large site fits in memory.
describe('logical backup in batches', () => {
  let siteDir: string;
  let backupsDir: string;
  let server: Server;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const ROWS = 1203;

  const settings = () => (schemaFor(getDatabase().db) as unknown as typeof import('../../src/server/db/schema.js')).siteSettings;
  const bulk = async () => (await execAll(getDatabase().db.select().from(settings()))).filter((r) => r.key.startsWith('bulk_'));
  const clear = () => execRun(getDatabase().db.delete(settings()).where(sql`${settings().value} = 'kept'`));
  const read = (name: string) => gunzipSync(readFileSync(join(backupsDir, name))).toString('utf8');

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-stream-'));
    backupsDir = join(siteDir, 'data', 'backups');
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    const rows = Array.from({ length: ROWS }, (_, i) => ({ key: `bulk_${String(i).padStart(5, '0')}`, value: 'kept', updatedAt: new Date().toISOString() }));
    for (let i = 0; i < rows.length; i += 200) await execRun(getDatabase().db.insert(settings()).values(rows.slice(i, i + 200)));
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('writes rows in batches and restores every one', async () => {
    const { fileName } = await createLogicalBackup(getDatabase(), { backupsDir });
    const lines = read(fileName).trim().split('\n').map((l) => JSON.parse(l) as { formatVersion?: number; core?: string; rows?: unknown[]; end?: boolean });
    expect(lines[0]!.formatVersion).toBe(2);
    expect(lines.at(-1)!.end).toBe(true);
    const batches = lines.filter((l) => l.core === 'siteSettings').map((l) => l.rows!.length);
    expect(batches.length).toBeGreaterThan(2);
    expect(Math.max(...batches)).toBeLessThanOrEqual(500);
    expect(readdirSync(backupsDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    await clear();
    await restoreLogicalBackup(getDatabase(), { fileName, backupsDir });
    const restored = await bulk();
    expect(restored.length).toBe(ROWS);
    expect(new Set(restored.map((r) => r.key)).size).toBe(ROWS);
  }, 120_000);

  it('refuses a cut-off or changed backup and leaves the data alone', async () => {
    const { fileName } = await createLogicalBackup(getDatabase(), { backupsDir });
    const text = read(fileName);
    const cut = text.slice(0, text.lastIndexOf('{"end"'));
    writeFileSync(join(backupsDir, 'cut.json.gz'), gzipSync(cut));
    writeFileSync(join(backupsDir, 'changed.json.gz'), gzipSync(text.replace('bulk_00000', 'bulk_99999')));
    await expect(restoreLogicalBackup(getDatabase(), { fileName: 'cut.json.gz', backupsDir })).rejects.toThrow(/incomplete/);
    await expect(restoreLogicalBackup(getDatabase(), { fileName: 'changed.json.gz', backupsDir })).rejects.toThrow(/checksum/);
    expect((await bulk()).length).toBe(ROWS);
  }, 120_000);

  it('still restores a backup made in the old single-document format', async () => {
    const { fileName } = await createLogicalBackup(getDatabase(), { backupsDir });
    const lines = read(fileName).trim().split('\n').map((l) => JSON.parse(l) as Record<string, never>);
    const [header, end] = [lines[0]!, lines.at(-1)!] as unknown as [Record<string, unknown>, { tables: Record<string, number> }];
    const data: { core: Record<string, unknown[]>; runtime: Record<string, unknown[]> } = { core: {}, runtime: {} };
    const { TABLE_KEYS } = await import('../../src/server/db/client.js');
    for (const key of TABLE_KEYS) data.core[key] = [];
    for (const line of lines.slice(1, -1) as unknown as { core?: string; table?: string; rows: unknown[] }[]) {
      if (line.core) data.core[line.core]!.push(...line.rows);
      else (data.runtime[line.table!] ??= []).push(...line.rows);
    }
    const manifest = { ...header, formatVersion: 1, tables: end.tables, sha256: createHash('sha256').update(JSON.stringify(data)).digest('hex') };
    writeFileSync(join(backupsDir, 'v1.json.gz'), gzipSync(JSON.stringify({ manifest, data })));

    await clear();
    await restoreLogicalBackup(getDatabase(), { fileName: 'v1.json.gz', backupsDir });
    expect((await bulk()).length).toBe(ROWS);
  }, 120_000);
});
