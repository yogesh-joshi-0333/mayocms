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
import { decryptBackupFile, encryptBackupFile } from './backup-crypto.js';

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
  const dbName = 'database' + extname(databaseBackup);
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
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify({ ...manifest, encrypted: Boolean(passphrase) }, null, 2));
  return { manifest, files: files.length };
}

/** Checks the bundle; returns the manifest, or throws BundleError listing every bad part. */
export async function checkBackupBundle(bundleDir: string): Promise<BundleManifest & { encrypted?: boolean }> {
  let manifest: BundleManifest & { encrypted?: boolean };
  try {
    manifest = JSON.parse(await readFile(join(bundleDir, 'manifest.json'), 'utf8'));
  } catch {
    throw new BundleError('BAD_MANIFEST', 'This folder is not a backup bundle (manifest.json is missing or unreadable).');
  }
  if (manifest.version !== 1 || !Array.isArray(manifest.parts)) {
    throw new BundleError('BAD_MANIFEST', 'The bundle manifest has an unknown format.');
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
  const out = async (from: string, to: string): Promise<void> => {
    await mkdir(dirname(to), { recursive: true });
    if (manifest.encrypted) await decryptBackupFile(from, to, opts.passphrase as string);
    else {
      const tmp = `${to}.part`;
      await copyFile(from, tmp);
      await rename(tmp, to).catch(async (e) => {
        await rm(tmp, { force: true });
        throw e;
      });
    }
  };
  let files = 0;
  for (const p of manifest.parts) {
    const from = join(opts.bundleDir, p.file);
    if (p.name === BUNDLE_DATABASE_PART) {
      await out(from, opts.databaseDest);
      continue;
    }
    const rel = relative(resolve(opts.siteDir), resolve(opts.siteDir, p.name));
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new BundleError('DAMAGED', `Part "${p.name}" points outside the site folder.`);
    }
    await out(from, resolve(opts.siteDir, p.name));
    files++;
  }
  return { files };
}
