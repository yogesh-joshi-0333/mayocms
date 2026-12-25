import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Ratchet for DB-TXN-001 (#80): raw better-sqlite3 `.prepare(` calls bypass the async adapter's
 * transaction queue. The per-file counts below may only go DOWN. Migrate a call to
 * execGet/execAll/execRun, then lower the number. Target: 0 outside db/migrate.ts.
 */
const ROOT = join(__dirname, '../../src/server');
const ALLOWED: Record<string, number> = {
  'db/migrate.ts': 1,
  'services/content/search-service.ts': 8,
  'services/db/backup-service.ts': 3,
  'services/db/batches.ts': 1,
  'services/db/site-migrations.ts': 2,
  'services/schema/model-service.ts': 2,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe('raw sqlite .prepare() ratchet (#80)', () => {
  it('does not grow in any file and every new file starts at zero', () => {
    const found: Record<string, number> = {};
    for (const f of walk(ROOT)) {
      const n = (readFileSync(f, 'utf8').match(/\.prepare\(/g) ?? []).length;
      if (n) found[relative(ROOT, f).replace(/\\/g, '/')] = n;
    }
    for (const [file, n] of Object.entries(found)) {
      expect(n, `${file} has more raw .prepare() calls than allowed`).toBeLessThanOrEqual(ALLOWED[file] ?? 0);
    }
    for (const [file, max] of Object.entries(ALLOWED)) {
      expect(found[file] ?? 0, `${file} dropped below ${max}: lower ALLOWED to lock the gain`).toBe(max);
    }
  });
});
