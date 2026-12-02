import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('database migration immutability (migrations.lock.json)', () => {
  it.each(['migrations', 'mysql-migrations'])('verifies no existing %s file has been modified compared to migrations.lock.json', (folder) => {
    const migrationsDir = resolve(process.cwd(), 'src', 'server', 'db', folder);
    const lockPath = join(migrationsDir, 'migrations.lock.json');
    expect(existsSync(lockPath)).toBe(true);

    const locked = JSON.parse(readFileSync(lockPath, 'utf8')) as Record<string, string>;
    for (const [filename, expectedHash] of Object.entries(locked)) {
      const filePath = join(migrationsDir, filename);
      expect(existsSync(filePath), `Missing locked migration: ${filename}`).toBe(true);
      const actualHash = createHash('sha256').update(readFileSync(filePath)).digest('hex');
      expect(actualHash, `Migration ${filename} was modified after commit!`).toBe(expectedHash);
    }
  });
});
