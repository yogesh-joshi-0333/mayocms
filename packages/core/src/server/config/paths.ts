/**
 * @module config/paths.ts
 * @description Resolves PACKAGE_DIR (installed core package: code, dist, built-in plugins,
 * default theme) and SITE_DIR (site runtime root: data, uploads, themes, plugins, .env).
 */

import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function findPackageDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, 'package.json'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

/** Directory of the installed core package (code, dist, built-in plugins, default theme). */
export const PACKAGE_DIR: string = findPackageDir();

/**
 * Pure site-folder rule (exported for tests):
 * 1. MAYO_SITE_DIR wins.
 * 2. Otherwise the current folder, except when that is the framework package itself inside the
 *    git clone (running `npm start` from the repo): then `<repo>/site`, so site data, uploads and
 *    uploaded themes never mix with framework source. Installed sites run from their own folder.
 */
export function resolveSiteDir(opts: { envSiteDir?: string; cwd: string; packageDir: string }): string {
  if (opts.envSiteDir) return resolve(opts.envSiteDir);
  const cwd = resolve(opts.cwd);
  const repoRoot = resolve(opts.packageDir, '..', '..');
  if (cwd === resolve(opts.packageDir) && existsSync(join(repoRoot, 'packages', 'core', 'package.json'))) {
    return join(repoRoot, 'site');
  }
  return cwd;
}

/** Resolves the current site directory (see resolveSiteDir). */
export function getSiteDir(): string {
  return resolveSiteDir({ envSiteDir: process.env.MAYO_SITE_DIR, cwd: process.cwd(), packageDir: PACKAGE_DIR });
}

/**
 * The uploads folder: `UPLOADS_DIR` (relative paths are relative to the site folder), else
 * `<site>/uploads`. Read live so writing and serving always agree (scan B10).
 */
export function getUploadsDir(siteDir: string = getSiteDir()): string {
  const configured = process.env.UPLOADS_DIR?.trim();
  if (!configured) return join(siteDir, 'uploads');
  return isAbsolute(configured) ? configured : resolve(siteDir, configured);
}

/** The SQLite file: `DATABASE_PATH` if set, else `<site>/data/mayo.db`. Read live. */
export function getDbPath(siteDir: string = getSiteDir()): string {
  return process.env.DATABASE_PATH ?? join(siteDir, 'data', 'mayo.db');
}

/** Snapshot of SITE_DIR at module load time. Prefer getSiteDir() when env vars may be set dynamically. */
export const SITE_DIR: string = getSiteDir();
