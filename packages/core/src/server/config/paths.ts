/**
 * @module config/paths.ts
 * @description Resolves PACKAGE_DIR (installed core package: code, dist, built-in plugins,
 * default theme) and SITE_DIR (site runtime root: data, uploads, themes, plugins, .env).
 */

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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

/** Resolves the current site directory dynamically from MAYO_SITE_DIR (or ASTROPRESS_BASE_DIR) or cwd. */
export function getSiteDir(): string {
  return resolve(process.env.MAYO_SITE_DIR ?? process.env.ASTROPRESS_BASE_DIR ?? process.cwd());
}

/** Snapshot of SITE_DIR at module load time. Prefer getSiteDir() when env vars may be set dynamically. */
export const SITE_DIR: string = getSiteDir();
