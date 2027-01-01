import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backupDateOf, listDatabaseBackups } from '../../src/server/services/db/backup-service.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('backup filename stamp validation (task 165)', () => {
  it('an impossible stamp falls back to the file time instead of rolling into the future', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-wave3-backup-'));
    dirs.push(dir);
    const damaged = 'mayo-2026-13-40T99-99-99.db';
    const real = 'mayo-2026-12-31T00-00-00.db';
    writeFileSync(join(dir, damaged), 'x');
    writeFileSync(join(dir, real), 'x');
    const old = new Date('2026-01-01T00:00:00Z');
    utimesSync(join(dir, damaged), old, old);

    const items = listDatabaseBackups(dir);
    expect(items[0]!.fileName).toBe(real);
    expect(items.find((i) => i.fileName === damaged)!.createdAt).toBe(old.toISOString());
  });

  it('a leap-day stamp is real, the same day in a plain year is not', () => {
    const leap = backupDateOf({ fileName: 'mayo-2024-02-29T12-00-00.db', sizeBytes: 1, createdAt: '2020-01-01T00:00:00.000Z' });
    expect(leap.toISOString()).toBe('2024-02-29T12:00:00.000Z');
    const plain = backupDateOf({ fileName: 'mayo-2026-02-29T12-00-00.db', sizeBytes: 1, createdAt: '2020-01-01T00:00:00.000Z' });
    expect(plain.toISOString()).toBe('2020-01-01T00:00:00.000Z');
  });
});
