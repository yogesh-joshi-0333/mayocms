/**
 * @module services/themes/theme-file-editor.ts
 * @description Admin theme file editor (Admin → Themes → Edit files), like WordPress's theme editor.
 *
 * Safety rules:
 * - Only uploaded themes in the site's `themes/` folder (not the built-in default, bundled themes,
 *   or prebuilt `astro-ssr` themes whose server code is compiled).
 * - Only text files with an allowed extension, at most MAX_FILE_BYTES; never paths outside the
 *   theme folder (real paths are compared, so symlinks cannot escape), hidden files or node_modules.
 * - Every save keeps the previous version under `data/theme-edits/<slug>/`, re-runs the package
 *   security scan and validates theme.json; a blocked scan or invalid manifest puts the previous
 *   content back. Astro themes are not rebuilt per save: they are marked "needs build" and the user
 *   builds once (a failed build keeps the previous build live).
 * - Turned off completely with MAYO_DISABLE_FILE_EDIT=1. The route layer allows super-admins only.
 */

import { plainIssueMessage } from '../../http/validation-message.js';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { getSiteDir } from '../../config/paths.js';
import type { MayoDB } from '../../db/client.js';
import { scanPackageSecurity, type SecurityScanReport } from '../shared/security-scanner.js';
import { keepFolders } from '../shared/kept-folders.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { ThemeError } from './theme-error.js';
import { getThemesRootDir, markThemeNeedsBuild, parseInstalledThemeManifest, ThemeManifestSchema } from './theme-service.js';

export const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 2000;
const EDITABLE_EXTENSIONS = new Set([
  '.astro', '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.json', '.md', '.txt', '.svg', '.xml',
]);
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.mayo']);

export interface ThemeFileEntry {
  path: string;
  size: number;
}

export interface SaveThemeFileResult {
  path: string;
  size: number;
  backup: string;
  /** Astro theme: saved but not live until the theme is built (POST /api/v1/themes/:slug/rebuild). */
  needsBuild: boolean;
  security: SecurityScanReport;
}

export function isThemeFileEditDisabled(): boolean {
  const v = (process.env.MAYO_DISABLE_FILE_EDIT ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function assertEnabled(): void {
  if (isThemeFileEditDisabled()) {
    throw new ThemeError('FILE_EDIT_DISABLED', 'Theme file editing is turned off on this site (MAYO_DISABLE_FILE_EDIT).', 403);
  }
}

/** The real folder of an editable (uploaded, non-prebuilt) theme. */
function editableThemeDir(slug: string, baseDir: string): { dir: string; type: string } {
  if (!/^[a-z0-9-]+$/.test(slug) || slug === 'default') {
    throw new ThemeError('THEME_NOT_EDITABLE', `Theme '${slug}' cannot be edited.`, 400);
  }
  const root = getThemesRootDir(baseDir);
  const dir = join(root, slug);
  if (!existsSync(join(dir, 'theme.json'))) {
    // Built-in and bundled themes live inside the mayocms package and are never editable.
    throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' is not an uploaded theme.`, 404);
  }
  let type = 'template';
  try {
    // Installed theme, read leniently; saving theme.json below stays strict.
    const manifest = parseInstalledThemeManifest(JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8')));
    if (manifest) type = manifest.type ?? 'template';
  } catch {
    // An unreadable theme.json can still be fixed in the editor.
  }
  if (type === 'astro-ssr') {
    throw new ThemeError('THEME_NOT_EDITABLE', 'Prebuilt (astro-ssr) themes are compiled and cannot be edited. Edit the source theme and rebuild it.', 400);
  }
  return { dir: realpathSync.native(dir), type };
}

function isSkippedSegment(name: string): boolean {
  return name.startsWith('.') || SKIPPED_DIRS.has(name);
}

/** Resolves a theme-relative path to a real file inside the theme folder, or throws. */
function resolveInside(themeDir: string, relPath: string, mustExist: boolean): string {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 300 || relPath.includes('\0')) {
    throw new ThemeError('INVALID_FILE_PATH', 'Invalid file path.', 400);
  }
  // Theme-relative only: no absolute paths, Windows drive letters or UNC paths.
  if (/^[\\/]/.test(relPath) || /^[a-zA-Z]:/.test(relPath) || relPath.includes(':')) {
    throw new ThemeError('INVALID_FILE_PATH', 'Invalid file path.', 400);
  }
  const segments = relPath.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '..' || s === '.' || isSkippedSegment(s))) {
    throw new ThemeError('INVALID_FILE_PATH', 'Invalid file path.', 400);
  }
  if (!EDITABLE_EXTENSIONS.has(extname(relPath).toLowerCase())) {
    throw new ThemeError('FILE_TYPE_NOT_EDITABLE', `Files of type '${extname(relPath) || '(none)'}' cannot be edited.`, 400);
  }
  const target = resolve(themeDir, ...segments);
  const inside = (p: string) => p === themeDir || p.startsWith(themeDir + sep);
  if (!inside(target)) throw new ThemeError('INVALID_FILE_PATH', 'Invalid file path.', 400);
  if (existsSync(target)) {
    if (lstatSync(target).isSymbolicLink() || !lstatSync(target).isFile()) {
      throw new ThemeError('INVALID_FILE_PATH', 'Only regular files can be edited.', 400);
    }
    if (!inside(realpathSync.native(target))) throw new ThemeError('INVALID_FILE_PATH', 'Invalid file path.', 400);
  } else {
    if (mustExist) throw new ThemeError('FILE_NOT_FOUND', `File '${relPath}' does not exist.`, 404);
    // New file: its existing parent folders must resolve inside the theme too.
    let parent = dirname(target);
    while (!existsSync(parent)) parent = dirname(parent);
    if (!inside(realpathSync.native(parent))) throw new ThemeError('INVALID_FILE_PATH', 'Invalid file path.', 400);
  }
  return target;
}

export function listThemeFiles(slug: string, baseDir: string = getSiteDir()): ThemeFileEntry[] {
  assertEnabled();
  const { dir } = editableThemeDir(slug, baseDir);
  const out: ThemeFileEntry[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (out.length >= MAX_FILES || isSkippedSegment(entry.name)) continue;
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && EDITABLE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        out.push({ path: relative(dir, full).split(sep).join('/'), size: lstatSync(full).size });
      }
    }
  };
  walk(dir);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function readThemeFile(slug: string, relPath: string, baseDir: string = getSiteDir()): { path: string; content: string } {
  assertEnabled();
  const { dir } = editableThemeDir(slug, baseDir);
  const file = resolveInside(dir, relPath, true);
  if (lstatSync(file).size > MAX_FILE_BYTES) {
    throw new ThemeError('FILE_TOO_LARGE', `File is larger than ${MAX_FILE_BYTES / 1024} KB and cannot be edited here.`, 400);
  }
  return { path: relPath, content: readFileSync(file, 'utf8') };
}

function backupName(relPath: string): string {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}__${relPath.replace(/[\\/]+/g, '__')}`;
}

export async function saveThemeFile(
  db: MayoDB,
  slug: string,
  relPath: string,
  content: string,
  baseDir: string = getSiteDir()
): Promise<SaveThemeFileResult> {
  assertEnabled();
  if (typeof content !== 'string') throw new ThemeError('INVALID_CONTENT', 'File content must be text.', 400);
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new ThemeError('FILE_TOO_LARGE', `File is larger than ${MAX_FILE_BYTES / 1024} KB.`, 400);
  }
  const { dir, type } = editableThemeDir(slug, baseDir);
  const file = resolveInside(dir, relPath, false);
  const isManifest = relative(dir, file) === 'theme.json';

  if (isManifest) {
    let json: unknown;
    try {
      json = JSON.parse(content);
    } catch {
      throw new ThemeError('INVALID_THEME_MANIFEST', 'theme.json is not valid JSON.', 400);
    }
    const parsed = ThemeManifestSchema.safeParse(json);
    if (!parsed.success) {
      throw new ThemeError('INVALID_THEME_MANIFEST', `Invalid theme.json: ${parsed.error.issues.map((i) => plainIssueMessage(i)).join(' ')}`, 400);
    }
    if (parsed.data.slug !== slug) throw new ThemeError('INVALID_THEME_MANIFEST', 'The theme slug cannot be changed here.', 400);
    if ((parsed.data.type ?? 'template') !== type) throw new ThemeError('INVALID_THEME_MANIFEST', 'The theme type cannot be changed here.', 400);
  }

  const existed = existsSync(file);
  const previous = existed ? readFileSync(file, 'utf8') : null;

  // Keep the previous version (an empty marker for a new file) before writing.
  const backupDir = join(baseDir, 'data', 'theme-edits', slug);
  mkdirSync(backupDir, { recursive: true });
  const backup = backupName(relPath);
  writeFileSync(join(backupDir, existed ? backup : `${backup}.new`), previous ?? '');

  const restore = () => {
    if (previous !== null) writeFileSync(file, previous);
    else rmSync(file, { force: true });
  };

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);

  const security = scanPackageSecurity(dir, 'theme');
  if (security.status === 'blocked') {
    restore();
    const reasons = security.findings.filter((f) => f.severity === 'critical').map((f) => `${f.file}: ${f.message}`).join('; ');
    throw new ThemeError('SECURITY_VIOLATION', `Save blocked by the security scanner: ${reasons}`, 403);
  }

  await keepFolders(db, [`themes/${slug}`], baseDir);

  // HTML template themes are read on each request, so the change is live now. Astro themes are not
  // rebuilt on every save: the user edits as many files as needed, then builds once
  // (POST /api/v1/themes/:slug/rebuild). A failed build keeps the previous build live.
  const needsBuild = type === 'astro';
  if (needsBuild) await markThemeNeedsBuild(db, slug);
  else publicRouteCache.invalidateAll();

  return { path: relPath, size: Buffer.byteLength(content, 'utf8'), backup, needsBuild, security };
}

export interface ThemeFileBackup {
  id: string;
  createdAt: string;
  /** The file did not exist before that save (restoring deletes nothing; it is listed for history only). */
  wasNew: boolean;
}

function backupDirFor(slug: string, baseDir: string): string {
  return join(baseDir, 'data', 'theme-edits', slug);
}

/** Backups of one file, newest first. */
export function listThemeFileBackups(slug: string, relPath: string, baseDir: string = getSiteDir()): ThemeFileBackup[] {
  assertEnabled();
  const { dir } = editableThemeDir(slug, baseDir);
  resolveInside(dir, relPath, false); // validates the path
  const suffix = `__${relPath.replace(/[\/]+/g, '__')}`;
  const folder = backupDirFor(slug, baseDir);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(suffix) || name.endsWith(`${suffix}.new`))
    .map((name) => {
      const stamp = name.slice(0, name.indexOf('__'));
      // 2026-12-03T17-23-19-911Z -> 2026-12-03T17:23:19.911Z
      const createdAt = stamp.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1:$2:$3.$4Z');
      return { id: name, createdAt, wasNew: name.endsWith('.new') };
    })
    .sort((a, b) => b.id.localeCompare(a.id));
}

/** Puts a backup's content back through saveThemeFile (so it is backed up and security-scanned again). */
export async function restoreThemeFileBackup(
  db: MayoDB,
  slug: string,
  relPath: string,
  backupId: string,
  baseDir: string = getSiteDir()
): Promise<SaveThemeFileResult> {
  assertEnabled();
  const backups = listThemeFileBackups(slug, relPath, baseDir);
  const match = backups.find((b) => b.id === backupId);
  if (!match) throw new ThemeError('BACKUP_NOT_FOUND', 'That backup does not exist for this file.', 404);
  if (match.wasNew) throw new ThemeError('BACKUP_EMPTY', 'The file did not exist before that save; there is no older content to restore.', 400);
  const content = readFileSync(join(backupDirFor(slug, baseDir), match.id), 'utf8');
  return saveThemeFile(db, slug, relPath, content, baseDir);
}
