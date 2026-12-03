/**
 * @module services/themes/theme-download.ts
 * @description Admin → Themes → Download: an uploaded theme's folder as a ZIP (re-uploadable as is).
 * Not for the built-in default theme. node_modules, build output and hidden files are left out.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import AdmZip from 'adm-zip';
import { getSiteDir } from '../../config/paths.js';
import { ThemeError } from './theme-error.js';
import { getThemesRootDir } from './theme-service.js';

const SKIPPED = new Set(['node_modules', 'dist', '.mayo']);

export function themeZip(slug: string, baseDir: string = getSiteDir()): Buffer {
  if (!/^[a-z0-9-]{1,60}$/.test(slug) || slug === 'default') {
    throw new ThemeError('THEME_NOT_DOWNLOADABLE', 'The built-in default theme cannot be downloaded. Use "Download starter theme" instead.', 400);
  }
  const dir = join(getThemesRootDir(baseDir), slug);
  if (!existsSync(join(dir, 'theme.json'))) throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' is not an uploaded theme.`, 404);

  const zip = new AdmZip();
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      // Regular files only: a symlink is never followed out of the theme folder.
      else if (entry.isFile()) zip.addFile(`${slug}/${relative(dir, full).split(sep).join('/')}`, readFileSync(full));
    }
  };
  walk(dir);
  return zip.toBuffer();
}
