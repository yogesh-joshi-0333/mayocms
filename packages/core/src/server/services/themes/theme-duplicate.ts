/**
 * @module services/themes/theme-duplicate.ts
 * @description Admin → Themes → Duplicate: copies an uploaded theme's source into a new theme with its
 * own slug and name, so it can be edited and changed without touching the original.
 *
 * Rules: the source must be an uploaded `template` or `astro` theme, or the built-in default (whose copy
 * is the portable starter Astro theme, because Mayo Default uses Mayo's internal code); not a prebuilt
 * `astro-ssr` theme, which has no source. The new slug must be free; node_modules, build output and
 * hidden folders are not copied; the copy is security-scanned like an upload.
 */

import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';
import type { MayoDB } from '../../db/client.js';
import { scanPackageSecurity } from '../shared/security-scanner.js';
import { starterAstroThemeFiles } from '../starters/starter-files.js';
import { keepFolders } from '../shared/kept-folders.js';
import { assertPackagesAreKept } from '../shared/zip-utils.js';
import { ThemeError } from './theme-error.js';
import { getActiveThemeSlug, getThemesRootDir, parseInstalledThemeManifest, ThemeManifestSchema, type InstalledTheme } from './theme-service.js';

const SLUG = /^[a-z0-9-]{1,60}$/;
const SKIPPED = new Set(['node_modules', 'dist', '.mayo']);

export async function duplicateTheme(
  db: MayoDB,
  sourceSlug: string,
  newSlug: string,
  newName: string,
  baseDir: string = getSiteDir()
): Promise<InstalledTheme> {
  assertPackagesAreKept('theme');
  if (!SLUG.test(newSlug) || newSlug === 'default') {
    throw new ThemeError('INVALID_THEME_SLUG', 'The new theme slug must use lowercase letters, numbers and hyphens (and not be "default").', 400);
  }
  const name = (newName ?? '').trim();
  if (name.length === 0 || name.length > 80) throw new ThemeError('INVALID_THEME_NAME', 'The new theme needs a name (at most 80 characters).', 400);
  if (!SLUG.test(sourceSlug)) throw new ThemeError('THEME_NOT_FOUND', `Theme '${sourceSlug}' does not exist.`, 404);

  const root = getThemesRootDir(baseDir);

  // Mayo Default is part of Mayo itself (its files use Mayo's internal code), so its "copy" is the
  // portable starter Astro theme: same template structure, only the public mayocms/theme API.
  if (sourceSlug === 'default') {
    const target = join(root, newSlug);
    if (existsSync(target)) throw new ThemeError('THEME_EXISTS', `A theme with the slug '${newSlug}' already exists.`, 409);
    for (const [file, body] of Object.entries(starterAstroThemeFiles(newSlug))) {
      mkdirSync(dirname(join(target, file)), { recursive: true });
      writeFileSync(join(target, file), body);
    }
    const manifest = { ...JSON.parse(readFileSync(join(target, 'theme.json'), 'utf8')), slug: newSlug, name, description: 'Editable theme based on Mayo Default (starter).' };
    writeFileSync(join(target, 'theme.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const security = scanPackageSecurity(target, 'theme');
    await keepFolders(db, [`themes/${newSlug}`], baseDir);
    const parsedNew = ThemeManifestSchema.parse(manifest);
    const activeSlug = await getActiveThemeSlug(db);
    return { ...parsedNew, isActive: activeSlug === newSlug, directory: target, security };
  }
  const source = join(root, sourceSlug);
  if (!existsSync(join(source, 'theme.json'))) throw new ThemeError('THEME_NOT_FOUND', `Theme '${sourceSlug}' is not an uploaded theme.`, 404);
  // The source is already installed, so it is read leniently: a pre-v2 theme can be duplicated.
  const sourceManifest = parseInstalledThemeManifest(JSON.parse(readFileSync(join(source, 'theme.json'), 'utf8')));
  if (!sourceManifest) throw new ThemeError('INVALID_THEME_MANIFEST', `Theme '${sourceSlug}' has an invalid theme.json.`, 400);
  const type = sourceManifest.type ?? 'template';
  if (type === 'astro-ssr') {
    throw new ThemeError('THEME_NOT_DUPLICABLE', 'Prebuilt (astro-ssr) themes have no source to copy. Install the source version of this theme to duplicate it.', 400);
  }

  const target = join(root, newSlug);
  if (existsSync(target)) throw new ThemeError('THEME_EXISTS', `A theme with the slug '${newSlug}' already exists.`, 409);

  cpSync(source, target, {
    recursive: true,
    // Symbolic links are never copied: a link could point outside the theme folder.
    filter: (src) => !(SKIPPED.has(basename(src)) || (basename(src).startsWith('.') && src !== source) || lstatSync(src).isSymbolicLink()),
  });

  const manifest = { ...JSON.parse(readFileSync(join(source, 'theme.json'), 'utf8')), slug: newSlug, name };
  writeFileSync(join(target, 'theme.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const security = scanPackageSecurity(target, 'theme');
  if (security.status === 'blocked') {
    rmSync(target, { recursive: true, force: true });
    throw new ThemeError('SECURITY_VIOLATION', 'The copy failed the security scan and was removed.', 403);
  }
  await keepFolders(db, [`themes/${newSlug}`], baseDir);

  const activeSlug = await getActiveThemeSlug(db);
  return { ...sourceManifest, slug: newSlug, name, isActive: activeSlug === newSlug, directory: target, security };
}
