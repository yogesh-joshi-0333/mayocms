import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { siteSettings } from '../../src/server/db/schema.js';
import { switchDatabase } from '../../src/server/services/db/db-switch.js';
import { onSqlite, testDialect } from '../helpers/dialect.js';

// A SQLite source so the statements sent to it can be watched; the target is the server under test.
describe.skipIf(onSqlite)('db:switch copies in batches', () => {
  it('never reads a whole table at once, and copies every row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-switch-batch-'));
    const source = createDatabase(join(dir, 'a.db'));
    try {
      runMigrations(source.db);
      const rows = Array.from({ length: 1203 }, (_, i) => ({ key: `bulk_${String(i).padStart(5, '0')}`, value: 'v', updatedAt: '2026-01-01' }));
      for (let i = 0; i < rows.length; i += 200) source.db.insert(siteSettings).values(rows.slice(i, i + 200)).run();

      const reads: string[] = [];
      const sqlite = source.sqlite!;
      const prepare = sqlite.prepare.bind(sqlite);
      sqlite.prepare = ((sql: string) => {
        if (/^select .* from "site_settings"/i.test(sql) && !/count\(/i.test(sql)) reads.push(sql);
        return prepare(sql);
      }) as typeof sqlite.prepare;

      const counts = await switchDatabase(source, { client: testDialect as 'mysql' | 'postgres', url: process.env.DATABASE_URL! }, { force: true });

      expect(counts.siteSettings).toBeGreaterThanOrEqual(1203);
      expect(reads.length).toBeGreaterThan(2);
      expect(reads.every((sql) => /limit/i.test(sql))).toBe(true);
    } finally {
      await source.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 120_000);
});
