/**
 * @module services/db/backup-manifest.ts
 * @description Manifest of a backup bundle: every part with its size and sha256. Files are hashed
 * as streams, so memory stays small whatever the size of the media. Part files must stay inside
 * the bundle folder.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

export interface BundlePart {
  name: string;
  file: string;
  size: number;
  sha256: string;
}

export interface BundleManifest {
  version: 1;
  createdAt: string;
  parts: BundlePart[];
}

export type ManifestProblem = 'MISSING' | 'SIZE' | 'CHANGED' | 'UNSAFE_PATH';

function inside(dir: string, file: string): string | null {
  const full = resolve(dir, file);
  const rel = relative(resolve(dir), full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return full;
}

function hashFile(path: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', (c) => h.update(c)).on('error', fail).on('end', () => ok(h.digest('hex')));
  });
}

export async function buildBundleManifest(
  dir: string,
  parts: Array<{ name: string; file: string }>,
  now: Date = new Date(),
): Promise<BundleManifest> {
  const seen = new Set<string>();
  const out: BundlePart[] = [];
  for (const p of parts) {
    if (seen.has(p.name)) throw new Error(`Backup part "${p.name}" is listed twice`);
    seen.add(p.name);
    const full = inside(dir, p.file);
    if (!full) throw new Error(`Backup part "${p.name}" is outside the bundle folder`);
    out.push({ name: p.name, file: p.file, size: (await stat(full)).size, sha256: await hashFile(full) });
  }
  return { version: 1, createdAt: now.toISOString(), parts: out };
}

/** Returns one entry per part that does not match; an empty list means the bundle is whole. */
export async function verifyBundleManifest(
  dir: string,
  manifest: BundleManifest,
): Promise<Array<{ name: string; problem: ManifestProblem }>> {
  const bad: Array<{ name: string; problem: ManifestProblem }> = [];
  for (const p of manifest.parts) {
    const full = inside(dir, p.file);
    if (!full) {
      bad.push({ name: p.name, problem: 'UNSAFE_PATH' });
      continue;
    }
    let size: number;
    try {
      size = (await stat(full)).size;
    } catch {
      bad.push({ name: p.name, problem: 'MISSING' });
      continue;
    }
    if (size !== p.size) bad.push({ name: p.name, problem: 'SIZE' });
    else if ((await hashFile(full)) !== p.sha256) bad.push({ name: p.name, problem: 'CHANGED' });
  }
  return bad;
}

/**
 * Lists the files that go into a bundle: every regular file under the given folders plus the given
 * single files, as relative paths with forward slashes, sorted. Symbolic links are skipped (they
 * could point outside the site), and so are `node_modules` folders. Missing folders are ignored.
 */
export async function listBundleFiles(
  root: string,
  folders: string[],
  singles: string[] = [],
): Promise<Array<{ name: string; file: string }>> {
  const out: string[] = [];
  async function walk(rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(resolve(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink() || e.name === 'node_modules') continue;
      const next = rel + '/' + e.name;
      if (e.isDirectory()) await walk(next);
      else if (e.isFile()) out.push(next);
    }
  }
  for (const f of folders) await walk(f);
  for (const f of singles) {
    try {
      if ((await stat(resolve(root, f))).isFile()) out.push(f);
    } catch {
      /* missing: nothing to save */
    }
  }
  return [...new Set(out)].sort().map((file) => ({ name: file, file }));
}
