import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupBundle, checkBackupBundle, restoreBackupBundle, BundleError } from '../../src/server/services/db/backup-bundle.js';

let root: string;
const site = () => join(root, 'site');
const out = () => join(root, 'bundle');
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mayo-bundle-'));
  mkdirSync(join(site(), 'uploads', '2026'), { recursive: true });
  mkdirSync(join(site(), 'themes', 'x'), { recursive: true });
  writeFileSync(join(site(), 'uploads', '2026', 'a.webp'), Buffer.alloc(2000, 5));
  writeFileSync(join(site(), 'themes', 'x', 'theme.json'), '{"id":"x"}');
  writeFileSync(join(root, 'db.bak'), 'DBDATA');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('backup bundle (#102)', () => {
  it('saves database and files, and brings them back after the site is lost', async () => {
    const r = await createBackupBundle({ siteDir: site(), outDir: out(), databaseBackup: join(root, 'db.bak') });
    expect(r.files).toBe(2);
    expect((await checkBackupBundle(out())).parts).toHaveLength(3);
    rmSync(site(), { recursive: true });
    const res = await restoreBackupBundle({ bundleDir: out(), siteDir: site(), databaseDest: join(root, 'restored.bak') });
    expect(res.files).toBe(2);
    expect(readFileSync(join(site(), 'themes', 'x', 'theme.json'), 'utf8')).toBe('{"id":"x"}');
    expect(readFileSync(join(site(), 'uploads', '2026', 'a.webp')).length).toBe(2000);
    expect(readFileSync(join(root, 'restored.bak'), 'utf8')).toBe('DBDATA');
  });

  it('locks every part with a passphrase and needs it to restore', async () => {
    await createBackupBundle({ siteDir: site(), outDir: out(), databaseBackup: join(root, 'db.bak'), passphrase: 'correct horse' });
    expect(readFileSync(join(out(), 'database.bak.enc')).includes('DBDATA')).toBe(false);
    const base = { bundleDir: out(), siteDir: join(root, 'new'), databaseDest: join(root, 'r.bak') };
    await expect(restoreBackupBundle(base)).rejects.toMatchObject({ code: 'NEEDS_PASSPHRASE' });
    await expect(restoreBackupBundle({ ...base, passphrase: 'wrong wrong' })).rejects.toThrow();
    await restoreBackupBundle({ ...base, passphrase: 'correct horse' });
    expect(readFileSync(join(root, 'new', 'themes', 'x', 'theme.json'), 'utf8')).toBe('{"id":"x"}');
    expect(readFileSync(join(root, 'r.bak'), 'utf8')).toBe('DBDATA');
  });

  it('writes nothing when a part was changed', async () => {
    await createBackupBundle({ siteDir: site(), outDir: out(), databaseBackup: join(root, 'db.bak') });
    writeFileSync(join(out(), 'files', 'themes', 'x', 'theme.json'), '{"id":"evil"}');
    const dest = join(root, 'new');
    const err = await restoreBackupBundle({ bundleDir: out(), siteDir: dest, databaseDest: join(root, 'r.bak') }).catch((e) => e);
    expect(err).toBeInstanceOf(BundleError);
    expect(err.code).toBe('DAMAGED');
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(join(root, 'r.bak'))).toBe(false);
  });

  it('refuses a folder that is not a bundle', async () => {
    mkdirSync(out());
    await expect(checkBackupBundle(out())).rejects.toMatchObject({ code: 'BAD_MANIFEST' });
  });
});
