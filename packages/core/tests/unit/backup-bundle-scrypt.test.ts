import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Counts key derivations; the real scrypt still runs.
const counter = vi.hoisted(() => ({ scrypt: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>();
  const scrypt = ((...args: Parameters<typeof real.scrypt>) => {
    counter.scrypt++;
    return (real.scrypt as (...a: unknown[]) => void)(...args);
  }) as typeof real.scrypt;
  return { ...real, default: { ...real, scrypt }, scrypt };
});

const { createBackupBundle, restoreBackupBundle } = await import('../../src/server/services/db/backup-bundle.js');
const { decryptBackupFile, verifyBackupPassphrase } = await import('../../src/server/services/db/backup-crypto.js');

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mayo-bundle-scrypt-'));
  mkdirSync(join(root, 'site', 'uploads'), { recursive: true });
  mkdirSync(join(root, 'site', 'themes', 'x'), { recursive: true });
  writeFileSync(join(root, 'site', 'uploads', 'a.txt'), 'A');
  writeFileSync(join(root, 'site', 'uploads', 'b.txt'), 'B');
  writeFileSync(join(root, 'site', 'themes', 'x', 'theme.json'), '{"id":"x"}');
  writeFileSync(join(root, 'db.bak'), 'DBDATA');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('locked bundle restore derives each key once', () => {
  it('checks and opens every part with one scrypt run per part', async () => {
    const bundleDir = join(root, 'bundle');
    await createBackupBundle({ siteDir: join(root, 'site'), outDir: bundleDir, databaseBackup: join(root, 'db.bak'), passphrase: 'correct horse' });
    counter.scrypt = 0;
    const res = await restoreBackupBundle({ bundleDir, siteDir: join(root, 'new'), databaseDest: join(root, 'r.bak'), passphrase: 'correct horse' });
    expect(res.files).toBe(3);
    expect(readFileSync(join(root, 'new', 'uploads', 'b.txt'), 'utf8')).toBe('B');
    expect(readFileSync(join(root, 'r.bak'), 'utf8')).toBe('DBDATA');
    // 4 parts (database + 3 files): before, each part was derived for the check and again to open it (8).
    expect(counter.scrypt).toBe(4);
  });

  it('keeps no key from a wrong passphrase', async () => {
    const bundleDir = join(root, 'bundle');
    await createBackupBundle({ siteDir: join(root, 'site'), outDir: bundleDir, databaseBackup: join(root, 'db.bak'), passphrase: 'correct horse' });
    const part = join(bundleDir, 'database.bak.enc');
    const keys = new Map<string, Buffer>();
    await expect(verifyBackupPassphrase(part, 'wrong wrong', keys)).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    expect(keys.size).toBe(0);
    await verifyBackupPassphrase(part, 'correct horse', keys);
    expect(keys.size).toBe(1);
    counter.scrypt = 0;
    await decryptBackupFile(part, join(root, 'out.bak'), 'correct horse', keys);
    expect(counter.scrypt).toBe(0);
    expect(readFileSync(join(root, 'out.bak'), 'utf8')).toBe('DBDATA');
  });
});
