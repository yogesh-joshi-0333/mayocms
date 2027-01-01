import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupBundle, checkBackupBundle, restoreBackupBundle, BundleError } from '../../src/server/services/db/backup-bundle.js';
import { encryptBackupFile } from '../../src/server/services/db/backup-crypto.js';
import { createHash } from 'node:crypto';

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

  it('refuses a bundle with no database part, or with a part listed twice', async () => {
    await createBackupBundle({ siteDir: site(), outDir: out(), databaseBackup: join(root, 'db.bak') });
    const manifestPath = join(out(), 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

    const noDb = { ...manifest, parts: manifest.parts.filter((p: { name: string }) => p.name !== 'database') };
    writeFileSync(manifestPath, JSON.stringify(noDb));
    await expect(checkBackupBundle(out())).rejects.toMatchObject({ code: 'BAD_MANIFEST' });
    const dest = join(root, 'new');
    await expect(restoreBackupBundle({ bundleDir: out(), siteDir: dest, databaseDest: join(root, 'r.bak') })).rejects.toMatchObject({ code: 'BAD_MANIFEST' });
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(join(root, 'r.bak'))).toBe(false);

    const doubled = { ...manifest, parts: [...manifest.parts, manifest.parts[1]] };
    writeFileSync(manifestPath, JSON.stringify(doubled));
    await expect(checkBackupBundle(out())).rejects.toMatchObject({ code: 'BAD_MANIFEST' });
  });

  it('writes nothing when a later part points outside the site folder', async () => {
    await createBackupBundle({ siteDir: site(), outDir: out(), databaseBackup: join(root, 'db.bak') });
    const manifestPath = join(out(), 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    writeFileSync(join(out(), 'files', 'evil-copy'), readFileSync(join(out(), manifest.parts[1].file)));
    manifest.parts.push({ ...manifest.parts[1], name: '../evil.txt', file: 'files/evil-copy' });
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const dest = join(root, 'new');
    await expect(restoreBackupBundle({ bundleDir: out(), siteDir: dest, databaseDest: join(root, 'r.bak') })).rejects.toBeInstanceOf(BundleError);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(join(root, 'r.bak'))).toBe(false);
    expect(existsSync(join(root, 'evil.txt'))).toBe(false);
  });

  it('writes nothing when one locked part was made with another passphrase', async () => {
    await createBackupBundle({ siteDir: site(), outDir: out(), databaseBackup: join(root, 'db.bak'), passphrase: 'correct horse' });
    // Re-lock one file part with a different passphrase and fix its manifest entry,
    // so the bundle still passes its checksum check.
    const partFile = join(out(), 'files', 'themes', 'x', 'theme.json.enc');
    const plain = join(root, 'theme.json');
    writeFileSync(plain, '{"id":"x"}');
    await encryptBackupFile(plain, partFile, 'another passphrase');
    const manifestPath = join(out(), 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const part = manifest.parts.find((p: { name: string }) => p.name === 'themes/x/theme.json');
    const bytes = readFileSync(partFile);
    part.size = bytes.length;
    part.sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await expect(checkBackupBundle(out())).resolves.toBeTruthy();

    const dest = join(root, 'new');
    await expect(
      restoreBackupBundle({ bundleDir: out(), siteDir: dest, databaseDest: join(root, 'r.bak'), passphrase: 'correct horse' })
    ).rejects.toThrow();
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(join(root, 'r.bak'))).toBe(false);
  });

  it('keeps the .json.gz name of a PostgreSQL/MySQL database backup', async () => {
    writeFileSync(join(root, 'mayo-backup-x.json.gz'), 'GZDATA');
    await createBackupBundle({ siteDir: site(), outDir: out(), databaseBackup: join(root, 'mayo-backup-x.json.gz') });
    const manifest = await checkBackupBundle(out());
    expect(manifest.parts.find((p) => p.name === 'database')?.file).toBe('database.json.gz');
    expect(readFileSync(join(out(), 'database.json.gz'), 'utf8')).toBe('GZDATA');
  });
});
