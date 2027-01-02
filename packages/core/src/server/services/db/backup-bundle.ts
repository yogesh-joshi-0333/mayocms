/**
 * @module services/db/backup-bundle.ts
 * @description Full-site backup bundle: one folder with the database backup, the files of media,
 * themes, plugins and config, and a manifest with size and sha256 of every stored part. With a
 * passphrase every part is locked (backup-crypto). Restoring checks the manifest first and writes
 * nothing when a part is missing, cut or changed.
 */

import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, relative, isAbsolute } from 'node:path';
import { buildBundleManifest, listBundleFiles, verifyBundleManifest, type BundleManifest } from './backup-manifest.js';
import { decryptBackupFile, encryptBackupFile, verifyBackupPassphrase, type BackupKeyCache } from './backup-crypto.js';

export const BUNDLE_FOLDERS = ['uploads', 'themes', 'plugins', 'config'];
export const BUNDLE_DATABASE_PART = 'database';

const SUFFIX = '.enc';

export class BundleError extends Error {
  constructor(
    public readonly code: 'BAD_MANIFEST' | 'DAMAGED' | 'NEEDS_PASSPHRASE',
    message: string,
    public readonly problems: Array<{ name: string; problem: string }> = [],
  ) {
    super(message);
    this.name = 'BundleError';
  }
}

async function store(src: string, dest: string, passphrase?: string): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  if (passphrase) await encryptBackupFile(src, dest, passphrase);
  else await copyFile(src, dest);
}

export async function createBackupBundle(opts: {
  siteDir: string;
  outDir: string;
  databaseBackup: string;
  passphrase?: string;
  folders?: string[];
  now?: Date;
}): Promise<{ manifest: BundleManifest; files: number }> {
  const { siteDir, outDir, databaseBackup, passphrase } = opts;
  const suffix = passphrase ? SUFFIX : '';
  // A PostgreSQL/MySQL backup is `*.json.gz`; keep both extensions so the part
  // still reads as a logical backup, not an anonymous `.gz`.
  const dbName = 'database' + (databaseBackup.endsWith('.json.gz') ? '.json.gz' : extname(databaseBackup));
  await mkdir(outDir, { recursive: true });
  const parts: Array<{ name: string; file: string }> = [];

  await store(databaseBackup, join(outDir, dbName + suffix), passphrase);
  parts.push({ name: BUNDLE_DATABASE_PART, file: dbName + suffix });

  const files = await listBundleFiles(siteDir, opts.folders ?? BUNDLE_FOLDERS);
  for (const f of files) {
    const stored = 'files/' + f.file + suffix;
    await store(resolve(siteDir, f.file), join(outDir, stored), passphrase);
    parts.push({ name: f.name, file: stored });
  }

  const manifest = await buildBundleManifest(outDir, parts, opts.now);
  // Written last and renamed into place: a bundle folder without a whole
  // manifest is never mistaken for a finished bundle.
  const manifestTmp = join(outDir, 'manifest.json.part');
  await writeFile(manifestTmp, JSON.stringify({ ...manifest, encrypted: Boolean(passphrase) }, null, 2));
  await rename(manifestTmp, join(outDir, 'manifest.json'));
  return { manifest, files: files.length };
}

/**
 * A part name is where the file goes back in the site folder, so it must be a
 * plain relative path with forward slashes: no absolute path, no `..` step, no
 * backslash (a separator on Windows), on any operating system.
 */
function isSafePartName(name: string): boolean {
  if (!name || name.includes('\\') || name.includes('\0') || isAbsolute(name) || /^[a-zA-Z]:/.test(name)) return false;
  return name.split('/').every((step) => step !== '' && step !== '.' && step !== '..');
}

/** Checks the bundle; returns the manifest, or throws BundleError listing every bad part. */
export async function checkBackupBundle(bundleDir: string): Promise<BundleManifest & { encrypted?: boolean }> {
  let manifest: BundleManifest & { encrypted?: boolean };
  try {
    manifest = JSON.parse(await readFile(join(bundleDir, 'manifest.json'), 'utf8'));
  } catch {
    throw new BundleError('BAD_MANIFEST', 'This folder is not a backup bundle (manifest.json is missing or unreadable).');
  }
  if (manifest.version !== 1 || !Array.isArray(manifest.parts) || (manifest.encrypted !== undefined && typeof manifest.encrypted !== 'boolean')) {
    throw new BundleError('BAD_MANIFEST', 'The bundle manifest has an unknown format.');
  }
  // The manifest is the only map back into the site, so its shape is checked
  // before any part is trusted: exactly one database part (a bundle without
  // one would "restore" files and silently leave the old database), no part
  // or stored file listed twice, and every destination a safe relative path.
  const names = new Set<string>();
  const files = new Set<string>();
  let databases = 0;
  for (const p of manifest.parts) {
    if (
      !p || typeof p.name !== 'string' || typeof p.file !== 'string' || !p.file ||
      !Number.isInteger(p.size) || p.size < 0 || typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256)
    ) {
      throw new BundleError('BAD_MANIFEST', 'The bundle manifest has an unknown format.');
    }
    if (names.has(p.name) || files.has(p.file)) {
      throw new BundleError('BAD_MANIFEST', `The bundle manifest lists "${p.name}" twice.`);
    }
    names.add(p.name);
    files.add(p.file);
    if (p.name === BUNDLE_DATABASE_PART) databases++;
    else if (!isSafePartName(p.name)) {
      throw new BundleError('BAD_MANIFEST', `Part "${p.name}" points outside the site folder.`);
    }
  }
  if (databases !== 1) {
    throw new BundleError('BAD_MANIFEST', 'The bundle has no database part, so it cannot bring the site back.');
  }
  const bad = await verifyBundleManifest(bundleDir, manifest);
  if (bad.length > 0) {
    throw new BundleError('DAMAGED', `The bundle is damaged: ${bad.map((b) => `${b.name} (${b.problem})`).join(', ')}`, bad);
  }
  return manifest;
}

/**
 * Puts the files of a bundle back into the site folder and the database backup at `databaseDest`.
 * The whole bundle is checked first. Files are written through a temporary name.
 */
export async function restoreBackupBundle(opts: {
  bundleDir: string;
  siteDir: string;
  databaseDest: string;
  passphrase?: string;
}): Promise<{ files: number }> {
  const manifest = await checkBackupBundle(opts.bundleDir);
  if (manifest.encrypted && !opts.passphrase) {
    throw new BundleError('NEEDS_PASSPHRASE', 'This bundle is locked: a passphrase is needed.');
  }
  // Each locked part has its own salt; the key proven in the check below is
  // reused when the part is opened, so scrypt runs once per part, not twice.
  const keys: BackupKeyCache = new Map();
  const out = async (from: string, to: string): Promise<void> => {
    await mkdir(dirname(to), { recursive: true });
    if (manifest.encrypted) await decryptBackupFile(from, to, opts.passphrase as string, keys);
    else {
      const tmp = `${to}.part`;
      await copyFile(from, tmp);
      await rename(tmp, to).catch(async (e) => {
        await rm(tmp, { force: true });
        throw e;
      });
    }
  };
  // Every destination is settled, and every locked part is proven to open with
  // this passphrase, before the first file is written: a bundle that cannot
  // finish must not leave a half-restored site behind.
  const plan = manifest.parts.map((p) => {
    if (p.name === BUNDLE_DATABASE_PART) return { from: join(opts.bundleDir, p.file), to: opts.databaseDest, isFile: false };
    const to = resolve(opts.siteDir, p.name);
    const rel = relative(resolve(opts.siteDir), to);
    if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
      throw new BundleError('DAMAGED', `Part "${p.name}" points outside the site folder.`);
    }
    return { from: join(opts.bundleDir, p.file), to, isFile: true };
  });
  if (manifest.encrypted) {
    for (const step of plan) await verifyBackupPassphrase(step.from, opts.passphrase as string, keys);
  }
  let files = 0;
  for (const step of plan) {
    await out(step.from, step.to);
    if (step.isFile) files++;
  }
  return { files };
}
