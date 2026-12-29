/**
 * @module services/themes/theme-service.ts
 * @description WordPress-equivalent Theme Manager for mayo.
 * Discovers themes in `themes/`, installs `.zip` theme packages, switches active themes
 * in `site_settings`, and renders active custom themes (compiled Astro SSR or HTML templates).
 */

import { incompatibility, isMayoRange, satisfiesMayo } from '../shared/mayo-range.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { MayoDB } from '../../db/client.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { getSiteDir, PACKAGE_DIR } from '../../config/paths.js';
import { siteSettings } from '../../db/schema.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { resolveDesignLayout, withFormsRendered } from '../content/design-layout.js';
import {
  getArchivePostType,
  getPublicNavigation,
  getPublicSiteSettings,
  getPublishedPostBySlug,
  getDefaultLocale,
  getHomeFeedPosts,
  getPublishedPosts,
  searchPublishedPosts,
  type PublicPostDTO,
} from '../content/public-content-service.js';
import { extractPackageZip } from '../shared/zip-utils.js';
import { forgetFolders, forgetThemeBuilds, keepFolders, keepThemeBuild, packagesInDatabase, linkMayo } from '../shared/kept-folders.js';
import { scanPackageSecurity, type SecurityScanReport } from '../shared/security-scanner.js';
import { formatSiteDate } from '../../../shared/site-date.js';
import { buildBreadcrumbJsonLd, buildProductJsonLd, jsonLdScript } from '../../../shared/seo.js';
import { canonicalUrl } from '../content/canonical-url.js';
import { getEnvConfig } from '../../config/env.js';
import { blocksToHtml, type TipTapNode } from '../content/tiptap-html.js';
import {
  buildAstroTheme,
  canBuildThemes,
  getThemeBuildsDir,
  isThemeBuildRunning,
  pruneThemeBuilds,
  ThemeBuildError,
} from './astro-theme-builder.js';

export const ThemeManifestSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/, 'Theme slug must be lowercase alphanumeric/hyphens'),
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(30),
  /** Which Mayo versions this works on, e.g. ">=0.1.0 <2". Checked on install and activation. */
  mayo: z.string().max(60).refine(isMayoRange, 'mayo must be a version range such as ">=0.1.0".').optional(),
  /** Plugins this theme looks best with (e.g. a shop theme and Mayo Shop). Only shown as a hint; never installed by itself. */
  recommends: z
    .array(
      z.object({
        slug: z.string().regex(/^[a-z0-9-]+$/).max(60),
        version: z.string().max(60).refine(isMayoRange, 'version must be a range such as ">=1.0.0".').optional(),
      }),
    )
    .max(10)
    .optional(),
  description: z.string().optional().default(''),
  author: z.string().optional().default('Community'),
  type: z.enum(['builtin', 'astro', 'astro-ssr', 'template']).default('template'),
  entry: z.string().optional().default('server/entry.mjs'),
  assetsDir: z.string().optional().default('assets'),
  /** Marketplace listing fields (free themes declare them; kept, not stripped). */
  license: z.string().max(60).optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  screenshots: z.array(z.string().min(1).max(200)).max(10).optional(),
});

export type ThemeManifest = z.infer<typeof ThemeManifestSchema>;

export interface UnmetRecommendation {
  slug: string;
  version?: string;
  reason: 'missing' | 'too-old';
}

/** Recommended plugins that are not installed, or are older than the range the theme asks for. Empty when all is fine. */
export function unmetRecommendations(
  recommends: ThemeManifest['recommends'],
  installed: ReadonlyMap<string, string>,
): UnmetRecommendation[] {
  const out: UnmetRecommendation[] = [];
  for (const r of recommends ?? []) {
    const have = installed.get(r.slug);
    if (have === undefined) out.push({ slug: r.slug, ...(r.version ? { version: r.version } : {}), reason: 'missing' });
    else if (r.version && !satisfiesMayo(r.version, have)) out.push({ slug: r.slug, version: r.version, reason: 'too-old' });
  }
  return out;
}

export interface InstalledTheme {
  slug: string;
  name: string;
  version: string;
  mayo?: string;
  recommends?: ThemeManifest['recommends'];
  /** Filled by the list route: recommended plugins that are missing or too old. */
  unmetRecommends?: UnmetRecommendation[];
  description: string;
  author: string;
  type: 'builtin' | 'astro' | 'astro-ssr' | 'template';
  isActive: boolean;
  directory: string | null;
  entry?: string;
  assetsDir?: string;
  license?: string;
  tags?: string[];
  screenshots?: string[];
  security?: SecurityScanReport;
  /** Free theme shipped inside the mayocms package (packages/core/themes/<slug>): selectable without upload. */
  bundled?: boolean;
  /** Astro theme whose files were edited since its last successful build. */
  needsBuild?: boolean;
  /** Upload result only: why posts or pages may not show as expected (not errors). */
  warnings?: string[];
}

/**
 * Checks an uploaded theme for what Mayo needs to show posts and pages, so a theme that was not
 * built for Mayo is reported on upload instead of silently showing no content.
 */
export function themeCompatibilityWarnings(dir: string, type: string): string[] {
  const warnings: string[] = [];
  if (type === 'template') {
    const htmlFiles = ['index.html', 'post.html', 'archive.html'].filter((f) => existsSync(join(dir, f)));
    const html = htmlFiles.map((f) => readFileSync(join(dir, f), 'utf8')).join(' ');
    if (!html.includes('{{content}}')) {
      warnings.push('No {{content}} placeholder found: posts and pages will not show their text. Add {{content}} where the main content goes.');
    }
    if (!html.includes('{{navigation}}')) {
      warnings.push('No {{navigation}} placeholder found: the site menu will not show. Add {{navigation}} in the header.');
    }
    if (!existsSync(join(dir, 'post.html'))) {
      warnings.push('No post.html: single posts and pages use index.html.');
    }
  } else if (type === 'astro') {
    const has = (p: string) => existsSync(join(dir, p));
    if (!has('pages/[...slug].astro')) {
      if (!has('templates/single.astro')) warnings.push("No templates/single.astro: single posts use the default theme's template.");
      if (!has('templates/page.astro')) warnings.push("No templates/page.astro: pages use the default theme's template.");
    }
  }
  return warnings;
}

/** Free source Astro themes shipped with Mayo besides `default` (e.g. `mac`); a site theme with the same slug wins. */
function listBundledThemes(activeSlug: string, skip: Set<string>): InstalledTheme[] {
  const root = join(PACKAGE_DIR, 'themes');
  if (!existsSync(root)) return [];
  const out: InstalledTheme[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'default' || skip.has(entry.name)) continue;
    try {
      const parsed = ThemeManifestSchema.safeParse(JSON.parse(readFileSync(join(root, entry.name, 'theme.json'), 'utf8')));
      if (!parsed.success || parsed.data.slug !== entry.name) continue;
      out.push({
        ...parsed.data,
        isActive: activeSlug === parsed.data.slug,
        directory: join(root, entry.name),
        bundled: true,
        security: { status: 'safe', scannedFiles: 0, findings: [] },
      });
    } catch {
      // Skip a bundled theme without a valid theme.json
    }
  }
  return out;
}

import { ThemeError } from './theme-error.js';
import { isMemberViewer, lockPostsForViewer, pluginPageUser } from './route-resolver.js';
import { resolvePluginPage } from '../plugins/plugin-pages.js';
import { renderSlot } from '../plugins/site-slots.js';

/** True when the real place of a file (links followed) is still inside the folder: a link must not lead out of it. */
function staysInside(filePath: string, folder: string): boolean {
  try {
    return realpathSync.native(filePath).startsWith(realpathSync.native(folder) + sep);
  } catch {
    return false;
  }
}

export { ThemeError };

export function getThemesRootDir(baseDir: string = getSiteDir()): string {
  return join(baseDir, 'themes');
}

export async function getActiveThemeSlug(db: MayoDB): Promise<string> {
  const row = await execGet(db
    .select()
    .from(siteSettings)
    .where(eq(siteSettings.key, 'active_theme')));
  return row?.value || 'default';
}

export async function listInstalledThemes(
  db: MayoDB,
  baseDir: string = getSiteDir()
): Promise<InstalledTheme[]> {
  const activeSlug = await getActiveThemeSlug(db);
  const themes: InstalledTheme[] = [
    {
      slug: 'default',
      name: 'Mayo Default',
      version: '1.0.0',
      description: 'Built-in theme, fast because it sends almost no JavaScript, with OpenGraph, Schema.org JSON-LD, and block components.',
      author: 'mayo',
      type: 'builtin',
      isActive: activeSlug === 'default',
      directory: null,
      security: { status: 'safe', scannedFiles: 0, findings: [] },
    },
  ];

  const root = getThemesRootDir(baseDir);
  if (!existsSync(root)) return [...themes, ...listBundledThemes(activeSlug, new Set())];

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(root, entry.name, 'theme.json');
    if (!existsSync(manifestPath)) continue;

    try {
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
      const parsed = ThemeManifestSchema.safeParse(raw);
      if (parsed.success) {
        if (parsed.data.slug === 'default') {
          themes[0] = {
            ...parsed.data,
            type: 'builtin',
            isActive: activeSlug === 'default',
            directory: join(root, entry.name),
            security: { status: 'safe', scannedFiles: 0, findings: [] },
          };
          continue;
        }
        const themeDir = join(root, entry.name);
        themes.push({
          ...parsed.data,
          isActive: activeSlug === parsed.data.slug,
          directory: themeDir,
          security: scanPackageSecurity(themeDir, 'theme'),
          ...(parsed.data.type === 'astro' && (await themeNeedsBuild(db, parsed.data.slug)) ? { needsBuild: true } : {}),
        });
      }
    } catch {
      // Skip malformed theme.json
    }
  }

  return [...themes, ...listBundledThemes(activeSlug, new Set(themes.map((t) => t.slug)))];
}

/**
 * The active theme as the public site needs it on every request: its manifest and folder only. Unlike
 * `listInstalledThemes` it does not security-scan every theme's files or ask the database whether each
 * Astro theme needs a build (scan C9: that ran on every page view). A site theme wins over a bundled one.
 */
export function findServedTheme(slug: string, baseDir: string = getSiteDir()): InstalledTheme | null {
  if (slug === 'default') return null;
  const fromDir = (dir: string, bundled: boolean): InstalledTheme | null => {
    const manifestPath = join(dir, 'theme.json');
    if (!existsSync(manifestPath)) return null;
    try {
      const parsed = ThemeManifestSchema.safeParse(JSON.parse(readFileSync(manifestPath, 'utf8')));
      if (!parsed.success || parsed.data.slug !== slug) return null;
      return { ...parsed.data, isActive: true, directory: dir, ...(bundled ? { bundled: true } : {}) };
    } catch {
      return null;
    }
  };
  const root = getThemesRootDir(baseDir);
  if (existsSync(root)) {
    // Usually the folder is named after the slug; otherwise look through the other manifests.
    const direct = fromDir(join(root, slug), false);
    if (direct) return direct;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === slug) continue;
      const theme = fromDir(join(root, entry.name), false);
      if (theme) return theme;
    }
  }
  const bundledRoot = join(PACKAGE_DIR, 'themes');
  return existsSync(bundledRoot) ? fromDir(join(bundledRoot, slug), true) : null;
}

const themeTrustKey = (slug: string) => `theme_trusted:${slug}`;
/** The same trust, for the copy kept in `.previous`, as `<trust>:<version>`: consent belongs to one version's files, not to the slug, so a kept copy swapped by hand for another version inherits nothing. */
const themePrevTrustKey = (slug: string) => `theme_trusted_prev:${slug}`;

/**
 * A compiled theme always holds code the scanner refuses (Astro's own runtime reads files), so it cannot be told apart
 * from a harmful one. It is accepted when a trusted publisher signed it, or when a super-admin accepts the findings.
 */
function needsConfirmation(name: string, security: SecurityScanReport, sha256?: string): ThemeError {
  const findings = [...new Set(security.findings.filter((f) => f.severity === 'critical').map((f) => f.message))];
  return new ThemeError(
    'THEME_NEEDS_CONFIRMATION',
    `"${name}" is a compiled theme. Mayo cannot check who made this copy, and the security scanner found code that can read files or run programs on your server. A super-admin has to confirm it.`,
    409,
    { findings, ...(sha256 ? { sha256 } : {}) }
  );
}

/** Inside the themes folder: the copy each update replaced, kept so the update can be undone. */
const PREVIOUS_THEME_DIR = '.previous';
const THEME_SLUG = /^[a-z0-9-]+$/;

function readThemeManifestAt(dir: string): ThemeManifest | null {
  try {
    const parsed = ThemeManifestSchema.safeParse(JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The manifest of the copy kept by the last update of this theme, if any. */
export function getPreviousThemeManifest(slug: string, baseDir: string = getSiteDir()): ThemeManifest | null {
  if (!THEME_SLUG.test(slug)) return null;
  return readThemeManifestAt(join(getThemesRootDir(baseDir), PREVIOUS_THEME_DIR, slug));
}

/**
 * Swaps the installed theme with the copy kept by the last update. The swapped-out version becomes
 * the new way back, so a second call goes forward again. A source theme is built again first; if that
 * fails nothing changes.
 *
 * The kept copy is checked before anything moves, exactly as activation checks the installed one:
 * a version the scanner blocks is never restored for a non-compiled theme, and a blocked compiled
 * theme needs the trust recorded for that copy (signed, or confirmed when it was installed) or a
 * fresh `confirmRisk`. Without this, rolling back was a way to serve — or later activate, under
 * the current version's trust — code nobody had accepted. The two versions' trust records swap
 * with their files.
 */
export async function rollbackTheme(
  db: MayoDB,
  slug: string,
  baseDir: string = getSiteDir(),
  options: { confirmRisk?: boolean } = {}
): Promise<InstalledTheme> {
  if (!THEME_SLUG.test(slug)) throw new ThemeError('INVALID_THEME_SLUG', `Invalid theme slug '${slug}'.`, 400);
  const root = resolve(getThemesRootDir(baseDir));
  const current = join(root, slug);
  const prev = join(root, PREVIOUS_THEME_DIR, slug);
  const prevManifest = readThemeManifestAt(prev);
  if (!prevManifest || prevManifest.slug !== slug || !existsSync(current)) {
    throw new ThemeError('NO_PREVIOUS_VERSION', `Theme '${slug}' has no previous version to go back to.`, 404);
  }
  const prevSecurity = scanPackageSecurity(prev, 'theme');
  if (prevSecurity.status === 'blocked' && prevManifest.type !== 'astro-ssr') {
    throw new ThemeError(
      'SECURITY_VIOLATION',
      `The earlier version of '${slug}' failed the security scan and cannot be restored.`,
      403
    );
  }
  const { findRevocation } = await import('../marketplace/revocations.js');
  if (await findRevocation(db, slug, prevManifest.version, 'theme')) {
    throw new ThemeError('THEME_REVOKED', `The earlier version of '${slug}' was withdrawn by the marketplace and cannot be restored.`, 409);
  }
  const recordedPrevTrust = await getSettingValue(db, themePrevTrustKey(slug));
  const prevTrust = recordedPrevTrust?.endsWith(`:${prevManifest.version}`) ? recordedPrevTrust.slice(0, -prevManifest.version.length - 1) : null;
  const confirming = prevSecurity.status === 'blocked' && !prevTrust;
  if (confirming && !options.confirmRisk) throw needsConfirmation(prevManifest.name, prevSecurity);
  const currentTrust = await getSettingValue(db, themeTrustKey(slug));
  const currentVersion = readThemeManifestAt(current)?.version;
  const tmp = join(root, PREVIOUS_THEME_DIR, `${slug}.swap-${Date.now()}`);
  const swap = () => {
    renameSync(current, tmp);
    try {
      renameSync(prev, current);
    } catch (err) {
      renameSync(tmp, current);
      throw err;
    }
    renameSync(tmp, prev);
  };
  swap();
  const isActive = (await getActiveThemeSlug(db)) === slug;
  if (isActive && prevManifest.type === 'astro') {
    try {
      await rebuildAstroTheme(db, slug, baseDir);
    } catch (err) {
      swap();
      await markThemeNeedsBuild(db, slug);
      const reason = err instanceof Error ? err.message : String(err);
      throw new ThemeError('THEME_BUILD_FAILED', `The earlier version did not build, so nothing was changed (${reason}).`, 409);
    }
  } else if (isActive) {
    publicRouteCache.invalidateAll();
  }
  invalidateThemeHandlerCache();
  // Consent follows the files: the restored copy keeps its own trust (or the confirmation just
  // given), and the swapped-out version's trust is kept with it for the way forward.
  await upsertSetting(db, themeTrustKey(slug), confirming ? 'confirmed' : (prevTrust ?? ''), false);
  await upsertSetting(db, themePrevTrustKey(slug), currentTrust && currentVersion ? `${currentTrust}:${currentVersion}` : '', false);
  await keepFolders(db, [`themes/${slug}`, `themes/${PREVIOUS_THEME_DIR}/${slug}`], baseDir);
  const found = (await listInstalledThemes(db, baseDir)).find((t) => t.slug === slug);
  return found ?? { ...prevManifest, isActive, directory: current, security: scanPackageSecurity(current, 'theme') };
}

/** Files served as JavaScript (express: .js .mjs .ecma), plus .cjs; Windows drops trailing dots and spaces. */
const SCRIPT_FILE = /\.(?:[cm]?js|ecma)[\s.]*$/i;

export async function installThemeFromZip(
  db: MayoDB,
  zipBuffer: Buffer,
  baseDir: string = getSiteDir(),
  options: {
    /**
     * Astro themes run server code in the main process, and a theme's script files run in every
     * visitor's browser from the site's own origin (with a signed-in super-admin's session): only
     * super-admins may install either. Checked before anything is
     * written to disk, so a refused upload can never replace an existing (possibly active) theme's files.
     */
    allowServerCode?: boolean;
    /** The caller verified the package's signature against a trusted publisher key. */
    signedBy?: string | null;
    /** SHA-256 of the ZIP whose scan findings a super-admin has read and accepted. */
    confirmedSha256?: string;
  } = { allowServerCode: true }
): Promise<InstalledTheme> {
  const root = getThemesRootDir(baseDir);
  mkdirSync(root, { recursive: true });

  let parsedManifest: ThemeManifest | null = null;
  let replacedExisting = false;
  let replacedVersion: string | undefined;

  const sha256 = createHash('sha256').update(zipBuffer).digest('hex');
  const trust = options.signedBy ? 'signed' : options.confirmedSha256?.toLowerCase() === sha256 ? 'confirmed' : null;
  let security!: SecurityScanReport;
  const canBuild = !packagesInDatabase() || (await canBuildThemes());
  const { targetDir } = extractPackageZip(zipBuffer, 'theme.json', (manifestRaw) => {
    let json: unknown;
    try {
      json = JSON.parse(manifestRaw);
    } catch {
      throw new ThemeError('INVALID_THEME_MANIFEST', 'theme.json is not valid JSON.');
    }

    const parsed = ThemeManifestSchema.safeParse(json);
    if (!parsed.success) {
      throw new ThemeError(
        'INVALID_THEME_MANIFEST',
        `Invalid theme.json: ${parsed.error.issues.map((i) => i.message).join(', ')}`
      );
    }

    if (parsed.data.slug === 'default') {
      throw new ThemeError('RESERVED_THEME_SLUG', "Theme slug 'default' is reserved.");
    }
    if (parsed.data.type === 'builtin') {
      throw new ThemeError('INVALID_THEME_MANIFEST', 'Invalid theme.json: type "builtin" is only for the theme that ships with Mayo.');
    }
    if (parsed.data.type === 'astro' && !canBuild) {
      throw new ThemeError(
        'THEME_BUILD_UNAVAILABLE',
        `Nothing was installed: ${parsed.data.name} is a source theme, and this host cannot build themes. Build it on your computer with "mayo theme:build" and upload the compiled ZIP.`,
        409
      );
    }
    if ((parsed.data.type === 'astro' || parsed.data.type === 'astro-ssr') && options.allowServerCode === false) {
      throw new ThemeError(
        'AUTH_FORBIDDEN',
        `Uploading server-executable (${parsed.data.type}) themes requires the super-admin role.`,
        403
      );
    }
    if (options.allowServerCode === false && new AdmZip(zipBuffer).getEntries().some((e) => SCRIPT_FILE.test(e.entryName))) {
      throw new ThemeError(
        'AUTH_FORBIDDEN',
        'Uploading a theme with JavaScript files requires the super-admin role (theme scripts run with the powers of any signed-in visitor).',
        403
      );
    }

    parsedManifest = parsed.data;
    replacedExisting = existsSync(join(root, parsed.data.slug));
    replacedVersion = replacedExisting ? readThemeManifestAt(join(root, parsed.data.slug))?.version : undefined;
    return join(root, parsed.data.slug);
  }, (stagingDir) => {
    security = scanPackageSecurity(stagingDir, 'theme');
    if (security.status === 'blocked' && parsedManifest!.type === 'astro-ssr' && !trust) {
      throw needsConfirmation(parsedManifest!.name, security, sha256);
    }
    if (security.status === 'blocked' && parsedManifest!.type !== 'astro-ssr') {
      const reasons = security.findings
        .filter((f) => f.severity === 'critical')
        .map((f) => `${f.file}: ${f.message}`)
        .join('; ');
      throw new ThemeError(
        'SECURITY_VIOLATION',
        `Theme upload blocked by security scanner: ${reasons}`,
        403
      );
    }

    if ((parsedManifest!.type ?? 'template') === 'template' && !existsSync(join(stagingDir, 'index.html'))) {
      throw new ThemeError('INVALID_THEME_PACKAGE', 'An HTML template theme must contain index.html.', 400);
    }

    if (parsedManifest!.type === 'astro') {
      const hasTemplateIndex = existsSync(join(stagingDir, 'templates', 'index.astro'));
      const hasPageIndex = existsSync(join(stagingDir, 'pages', 'index.astro'));
      if (!hasTemplateIndex && !hasPageIndex) {
        throw new ThemeError(
          'INVALID_THEME_PACKAGE',
          'Astro theme must contain templates/index.astro or pages/index.astro.',
          400
        );
      }
    }
  }, (target) => join(root, PREVIOUS_THEME_DIR, basename(target)));

  const keptBefore = existsSync(join(root, PREVIOUS_THEME_DIR, parsedManifest!.slug));
  await keepFolders(db, [`themes/${parsedManifest!.slug}`, ...(keptBefore ? [`themes/${PREVIOUS_THEME_DIR}/${parsedManifest!.slug}`] : [])], baseDir);
  // The replaced version's trust stays with its kept copy, so rolling back to it needs no new
  // confirmation; a kept copy of unknown origin (nothing was replaced) gets none.
  const replacedTrust = replacedExisting && keptBefore ? await getSettingValue(db, themeTrustKey(parsedManifest!.slug)) : null;
  await upsertSetting(db, themePrevTrustKey(parsedManifest!.slug), replacedTrust && replacedVersion ? `${replacedTrust}:${replacedVersion}` : '', false);
  // Belongs to exactly these files: every install writes it anew.
  await upsertSetting(db, themeTrustKey(parsedManifest!.slug), trust ?? '', false);
  const activeSlug = await getActiveThemeSlug(db);
  const warnings = themeCompatibilityWarnings(targetDir, parsedManifest!.type ?? 'template');
  // A warning only: published themes exist whose range was written too strictly to enforce.
  const unfit = incompatibility(parsedManifest!.name, parsedManifest!.mayo);
  if (unfit) warnings.push(unfit);
  const isActive = activeSlug === parsedManifest!.slug;
  if (isActive && parsedManifest!.type === 'astro') {
    // The site serves the active theme's last build, not its files: build the new version now, or
    // the update shows no change. A failed build keeps the previous build live.
    try {
      await rebuildAstroTheme(db, parsedManifest!.slug, baseDir);
    } catch (err) {
      await markThemeNeedsBuild(db, parsedManifest!.slug);
      const reason = err instanceof Error ? err.message : String(err);
      warnings.push(`The new version did not build, so the site still shows the previous version (${reason}). Fix the theme, then press Build.`);
    }
  } else if (isActive) {
    publicRouteCache.invalidateAll();
  }
  return {
    ...parsedManifest!,
    isActive,
    directory: targetDir,
    security,
    ...(warnings.length ? { warnings } : {}),
  };
}

async function upsertSetting(
  db: MayoDB,
  key: string,
  value: string,
  isPublic: boolean,
  updatedAt = new Date().toISOString()
): Promise<void> {
  await execRun(
    db
      .insert(siteSettings)
      .values({ key, value, isPublic, updatedAt })
      .onConflictDoUpdate({
        target: siteSettings.key,
        set: { value, isPublic, updatedAt },
      })
  );
}

async function getSettingValue(db: MayoDB, key: string): Promise<string | null> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
  return row ? row.value : null;
}

/** Set by the theme file editor when an Astro theme's source changed; cleared by a successful build. */
export async function markThemeNeedsBuild(db: MayoDB, slug: string): Promise<void> {
  await upsertSetting(db, `theme_needs_build:${slug}`, '1', false);
}

export async function themeNeedsBuild(db: MayoDB, slug: string): Promise<boolean> {
  return (await getSettingValue(db, `theme_needs_build:${slug}`)) === '1';
}

type AstroRequestHandler = (rq: Request, rs: Response, nx: NextFunction) => void | Promise<void>;
const astroHandlerCache = new Map<string, AstroRequestHandler>();

function runBufferedAstroHandler(
  handler: AstroRequestHandler,
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    const origWriteHead = res.writeHead.bind(res);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origDestroy = res.destroy.bind(res);
    const origFlushHeaders = res.flushHeaders?.bind(res);

    let capturedStatus: number | undefined;
    let capturedHeaders: Record<string, unknown> | undefined;
    const chunks: Buffer[] = [];
    let settled = false;

    const toBuffer = (chunk: unknown): Buffer => {
      if (Buffer.isBuffer(chunk)) return chunk;
      if (chunk instanceof Uint8Array) return Buffer.from(chunk);
      return Buffer.from(String(chunk));
    };

    const restore = () => {
      res.writeHead = origWriteHead;
      res.write = origWrite;
      res.end = origEnd;
      res.destroy = origDestroy;
      if (origFlushHeaders) res.flushHeaders = origFlushHeaders;
    };

    res.flushHeaders = () => {};
    res.writeHead = ((status: number, reasonOrHeaders?: unknown, maybeHeaders?: unknown) => {
      capturedStatus = status;
      const hdrs =
        typeof reasonOrHeaders === 'object' && reasonOrHeaders !== null
          ? reasonOrHeaders
          : typeof maybeHeaders === 'object' && maybeHeaders !== null
            ? maybeHeaders
            : undefined;
      if (hdrs) {
        capturedHeaders = { ...(capturedHeaders ?? {}), ...(hdrs as Record<string, unknown>) };
      }
      return res;
    }) as typeof res.writeHead;

    res.write = ((chunk: unknown, encodingOrCb?: unknown, maybeCb?: unknown) => {
      if (chunk) chunks.push(toBuffer(chunk));
      const cb = typeof encodingOrCb === 'function' ? encodingOrCb : maybeCb;
      if (typeof cb === 'function') (cb as () => void)();
      return true;
    }) as typeof res.write;

    res.destroy = ((err?: Error) => {
      if (!settled) {
        settled = true;
        restore();
        next(err ?? new Error('Theme rendering failed'));
        resolvePromise();
      }
      return res;
    }) as typeof res.destroy;

    res.end = ((chunk?: unknown, ...args: unknown[]) => {
      if (settled) return res;
      settled = true;
      const isErrorFallback = res.statusCode >= 400 && (!capturedStatus || capturedStatus < 400);
      if (isErrorFallback) {
        chunks.length = 0;
      }
      if (chunk && typeof chunk !== 'function') {
        chunks.push(toBuffer(chunk));
      }
      restore();
      if (!isErrorFallback && capturedStatus !== undefined) {
        res.statusCode = capturedStatus;
      }
      if (capturedHeaders) {
        for (const [k, v] of Object.entries(capturedHeaders)) {
          if (v !== undefined) res.setHeader(k, v as string | string[]);
        }
      }
      const body = Buffer.concat(chunks);
      const cb = typeof chunk === 'function' ? chunk : args.find((a) => typeof a === 'function');
      const result = cb
        ? (origEnd as (d: Buffer, c: unknown) => Response)(body, cb)
        : (origEnd as (d: Buffer) => Response)(body);
      resolvePromise();
      return result;
    }) as typeof res.end;

    const wrappedNext: NextFunction = (err?: unknown) => {
      if (!settled) {
        settled = true;
        restore();
        next(err);
        resolvePromise();
      }
    };

    Promise.resolve(handler(req, res, wrappedNext)).catch((err) => {
      if (!settled) {
        settled = true;
        restore();
        next(err);
        resolvePromise();
      }
    });
  });
}

export function invalidateThemeHandlerCache(entryPath?: string): void {
  if (entryPath) {
    astroHandlerCache.delete(entryPath);
  } else {
    astroHandlerCache.clear();
  }
}

export async function activateTheme(
  db: MayoDB,
  slug: string,
  baseDir: string = getSiteDir(),
  options: { confirmRisk?: boolean } = {}
): Promise<InstalledTheme> {
  const installed = await listInstalledThemes(db, baseDir);
  const target = installed.find((t) => t.slug === slug);
  if (!target) {
    throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' is not installed.`, 404);
  }
  // A theme the marketplace withdrew (signed revocation list) stays off.
  const { findRevocation } = await import('../marketplace/revocations.js');
  const revoked = await findRevocation(db, slug, target.version, 'theme');
  if (revoked) {
    throw new ThemeError('THEME_REVOKED', `Theme '${slug}' was withdrawn by the marketplace and cannot be switched on.`, 409);
  }
  if (target.security?.status === 'blocked' && target.type !== 'astro-ssr') {
    throw new ThemeError(
      'SECURITY_VIOLATION',
      `Theme '${slug}' failed security scan and cannot be activated.`,
      403
    );
  }
  // Compiled themes copied into the folder by hand, or installed before this check, are confirmed here once.
  if (target.security?.status === 'blocked' && !(await getSettingValue(db, themeTrustKey(slug)))) {
    if (!options.confirmRisk) throw needsConfirmation(target.name, target.security);
    await upsertSetting(db, themeTrustKey(slug), 'confirmed', false);
  }

  const nowIso = new Date().toISOString();
  if (target.type === 'astro' && target.directory) {
    let built;
    try {
      built = await buildAstroTheme(target.directory, slug, { siteDir: baseDir });
    } catch (err) {
      const errText = err instanceof ThemeBuildError && err.log ? err.log : err instanceof Error ? err.message : String(err);
      await upsertSetting(db, `theme_build_error:${slug}`, errText, false, nowIso);
      throw err;
    }
    await keepThemeBuild(db, slug, built.buildId, baseDir); // before it goes live, so every copy can serve it

    await execTransaction(db, async (tx) => {
      await upsertSetting(tx as unknown as MayoDB, 'active_theme', slug, true, nowIso);
      await upsertSetting(tx as unknown as MayoDB, 'active_theme_build', built.buildId, false, nowIso);
      await upsertSetting(tx as unknown as MayoDB, `theme_build_error:${slug}`, '', false, nowIso);
      await upsertSetting(tx as unknown as MayoDB, `theme_needs_build:${slug}`, '', false, nowIso);
    });
    pruneThemeBuilds(slug, 2, baseDir);
    invalidateThemeHandlerCache();
  } else {
    await execTransaction(db, async (tx) => {
      await upsertSetting(tx as unknown as MayoDB, 'active_theme', slug, true, nowIso);
      await upsertSetting(tx as unknown as MayoDB, 'active_theme_build', '', false, nowIso);
    });
  }

  publicRouteCache.invalidateAll();
  return { ...target, isActive: true };
}

export async function rebuildAstroTheme(
  db: MayoDB,
  slug: string,
  baseDir: string = getSiteDir()
): Promise<{ buildId: string; builtAt: string }> {
  const installed = await listInstalledThemes(db, baseDir);
  const target = installed.find((t) => t.slug === slug);
  if (!target || !target.directory) {
    throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' is not installed.`, 404);
  }
  if (target.type !== 'astro') {
    throw new ThemeError('INVALID_THEME_TYPE', `Theme '${slug}' is not a source Astro theme.`, 400);
  }

  const nowIso = new Date().toISOString();
  let built;
  try {
    built = await buildAstroTheme(target.directory, slug, { siteDir: baseDir });
  } catch (err) {
    const errText = err instanceof ThemeBuildError && err.log ? err.log : err instanceof Error ? err.message : String(err);
    await upsertSetting(db, `theme_build_error:${slug}`, errText, false, nowIso);
    throw err;
  }

  await keepThemeBuild(db, slug, built.buildId, baseDir);
  const activeSlug = await getActiveThemeSlug(db);
  await upsertSetting(db, `theme_build_error:${slug}`, '', false, nowIso);
  await upsertSetting(db, `theme_needs_build:${slug}`, '', false, nowIso);
  if (activeSlug === slug) {
    await upsertSetting(db, 'active_theme_build', built.buildId, false, nowIso);
    publicRouteCache.invalidateAll();
  }
  pruneThemeBuilds(slug, 2, baseDir);
  invalidateThemeHandlerCache();

  return { buildId: built.buildId, builtAt: nowIso };
}

export async function getThemeBuildStatus(
  db: MayoDB,
  slug: string,
  baseDir: string = getSiteDir()
): Promise<{ running: boolean; buildId: string | null; builtAt: string | null; lastError: string | null }> {
  const activeSlug = await getActiveThemeSlug(db);
  let buildId = activeSlug === slug ? await getSettingValue(db, 'active_theme_build') : null;
  if (buildId === '') buildId = null;

  let builtAt: string | null = null;
  const buildsRoot = getThemeBuildsDir(slug, baseDir);
  if (!buildId && existsSync(buildsRoot)) {
    const dirs = readdirSync(buildsRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a));
    if (dirs[0]) buildId = dirs[0];
  }

  if (buildId) {
    const metaPath = join(buildsRoot, buildId, 'build.json');
    if (existsSync(metaPath)) {
      try {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { builtAt?: string };
        builtAt = meta.builtAt ?? null;
      } catch {
        builtAt = null;
      }
    }
  }

  const rawErr = await getSettingValue(db, `theme_build_error:${slug}`);
  const lastError = rawErr && rawErr.length > 0 ? rawErr : null;

  return {
    running: isThemeBuildRunning(),
    buildId,
    builtAt,
    lastError,
  };
}

export async function ensureActiveThemeBuild(
  db: MayoDB,
  siteDir: string = getSiteDir()
): Promise<'ok' | 'rebuilt' | 'fallback-default'> {
  const activeSlug = await getActiveThemeSlug(db);
  if (activeSlug === 'default') return 'ok';

  const installed = await listInstalledThemes(db, siteDir);
  const theme = installed.find((t) => t.slug === activeSlug);
  if (!theme || theme.type !== 'astro' || !theme.directory) {
    return 'ok';
  }

  const buildId = await getSettingValue(db, 'active_theme_build');
  if (buildId) {
    const entryPath = join(getThemeBuildsDir(activeSlug, siteDir), buildId, 'dist', 'server', 'entry.mjs');
    if (existsSync(entryPath)) {
      return 'ok';
    }
  }

  try {
    await activateTheme(db, activeSlug, siteDir);
    return 'rebuilt';
  } catch {
    const nowIso = new Date().toISOString();
    await execTransaction(db, async (tx) => {
      await upsertSetting(tx as unknown as MayoDB, 'active_theme', 'default', true, nowIso);
      await upsertSetting(tx as unknown as MayoDB, 'active_theme_build', '', false, nowIso);
    });
    publicRouteCache.invalidateAll();
    return 'fallback-default';
  }
}

export async function deleteTheme(
  db: MayoDB,
  slug: string,
  baseDir: string = getSiteDir()
): Promise<void> {
  if (slug === 'default') {
    throw new ThemeError('CANNOT_DELETE_BUILTIN_THEME', 'Default theme cannot be deleted.', 400);
  }
  if ((await getActiveThemeSlug(db)) === slug) {
    throw new ThemeError(
      'CANNOT_DELETE_ACTIVE_THEME',
      'Activate another theme before deleting the currently active theme.',
      400
    );
  }

  const themesRoot = resolve(getThemesRootDir(baseDir));
  if (!/^[a-z0-9-]+$/.test(slug)) {
    throw new ThemeError('INVALID_THEME_SLUG', `Invalid theme slug '${slug}'.`, 400);
  }
  const themeDir = resolve(themesRoot, slug);
  if (!existsSync(themeDir) && existsSync(join(PACKAGE_DIR, 'themes', slug, 'theme.json'))) {
    throw new ThemeError('CANNOT_DELETE_BUILTIN_THEME', `Theme '${slug}' ships with Mayo and cannot be deleted.`, 400);
  }
  if (!themeDir.startsWith(themesRoot + sep) || !existsSync(themeDir)) {
    throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' not found.`, 404);
  }

  rmSync(themeDir, { recursive: true, force: true });
  rmSync(join(getThemesRootDir(baseDir), PREVIOUS_THEME_DIR, slug), { recursive: true, force: true });
  await forgetFolders(db, [`themes/${slug}`, `themes/${PREVIOUS_THEME_DIR}/${slug}`], baseDir);
  await forgetThemeBuilds(db, slug, baseDir);
  await upsertSetting(db, themeTrustKey(slug), '', false);
  await upsertSetting(db, themePrevTrustKey(slug), '', false);
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Sign-in, sign-up and account pages are Mayo's own (forms, 2FA, passkeys); most themes have none. */
const CORE_ACCOUNT_PAGES = new Set(['login', 'register', 'account']);

/**
 * The account page a request is for (`login`, `register`, `account`), when the active theme does not
 * ship its own: then the built-in page answers instead of the theme's 404. Only an Astro source theme can
 * have one (`pages/<name>.astro`).
 */
export function coreAccountPage(theme: InstalledTheme, path: string): string | null {
  const match = /^\/([a-z]+)\/?$/.exec(path);
  const name = match?.[1];
  if (!name || !CORE_ACCOUNT_PAGES.has(name)) return null;
  if (theme.type === 'astro' && theme.directory && existsSync(join(theme.directory, 'pages', `${name}.astro`))) {
    return null;
  }
  return name;
}

function renderTemplateTokens(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => vars[key] ?? '');
}

/**
 * Express middleware that renders public routes using a custom uploaded theme when
 * `active_theme` !== 'default'. Falls through to core Astro SSR when `'default'` is active.
 */
export async function handleCustomThemeRequest(
  db: MayoDB,
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const activeSlug = await getActiveThemeSlug(db);
  if (activeSlug === 'default') {
    next();
    return;
  }

  const theme = findServedTheme(activeSlug);
  if (!theme || !theme.directory) {
    next();
    return;
  }

  // Serve theme static assets under /theme-assets/*
  if (req.path.startsWith('/theme-assets/')) {
    const rel = req.path.replace(/^\/theme-assets\//, '');
    const themeRoot = resolve(theme.directory);
    const assetsRoot = resolve(themeRoot, theme.assetsDir ?? 'assets');
    if (assetsRoot !== themeRoot && !assetsRoot.startsWith(themeRoot + sep)) {
      res.status(404).end();
      return;
    }
    const filePath = resolve(assetsRoot, rel);
    if (filePath.startsWith(assetsRoot + sep) && existsSync(filePath)) {
      // Serve the real file under its real name: a symlink must not lead outside the assets folder, and on
      // Windows a short name ("X~1.JS") must not give a file the content type of an extension it lacks.
      const real = realpathSync.native(filePath);
      if (real.startsWith(realpathSync.native(assetsRoot) + sep) && statSync(real).isFile()) {
        res.sendFile(real);
        return;
      }
    }
    res.status(404).end();
    return;
  }

  if (coreAccountPage(theme, req.path)) {
    next();
    return;
  }

  // Compiled Astro theme from source (trusted super-admin-installed code; built into .mayo/theme-builds)
  if (theme.type === 'astro') {
    const buildId = await getSettingValue(db, 'active_theme_build');
    if (buildId) {
      const buildDir = join(getThemeBuildsDir(theme.slug), buildId);
      const clientDir = resolve(buildDir, 'dist', 'client');
      if ((req.method === 'GET' || req.method === 'HEAD') && req.path !== '/' && existsSync(clientDir)) {
        const rel = req.path.replace(/^\/+/, '');
        const filePath = resolve(clientDir, rel);
        if (filePath.startsWith(clientDir + sep) && existsSync(filePath) && statSync(filePath).isFile() && staysInside(filePath, clientDir)) {
          res.sendFile(rel, { root: clientDir });
          return;
        }
      }

      const entryPath = join(buildDir, 'dist', 'server', 'entry.mjs');
      if (existsSync(entryPath)) {
        let handler = astroHandlerCache.get(entryPath);
        if (!handler) {
          linkMayo();
          const mod = (await import(`${pathToFileURL(entryPath).href}?t=${statSync(entryPath).mtimeMs}`)) as {
            handler?: AstroRequestHandler;
          };
          if (typeof mod.handler === 'function') {
            handler = mod.handler;
            astroHandlerCache.set(entryPath, handler);
          }
        }
        if (handler) {
          await runBufferedAstroHandler(handler, req, res, next);
          return;
        }
      }
    }
    next();
    return;
  }

  // Compiled Astro SSR theme pack (trusted super-admin-installed code; enforce entry path containment)
  if (theme.type === 'astro-ssr') {
    const themeRoot = resolve(theme.directory);
    const clientDir = resolve(themeRoot, 'client');
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path !== '/' && existsSync(clientDir)) {
      const rel = req.path.replace(/^\/+/, '');
      const filePath = resolve(clientDir, rel);
      if (filePath.startsWith(clientDir + sep) && existsSync(filePath) && statSync(filePath).isFile() && staysInside(filePath, clientDir)) {
        res.sendFile(rel, { root: clientDir });
        return;
      }
    }
    const entryPath = resolve(themeRoot, theme.entry ?? 'server/entry.mjs');
    if (entryPath.startsWith(themeRoot + sep) && existsSync(entryPath)) {
      // The time makes Node load an updated theme instead of the version it has in memory.
      linkMayo();
      const mod = (await import(`${pathToFileURL(entryPath).href}?t=${statSync(entryPath).ctimeMs}`)) as {
        handler?: (rq: Request, rs: Response, nx: NextFunction) => void;
      };
      if (typeof mod.handler === 'function') {
        mod.handler(req, res, next);
        return;
      }
    }
    next();
    return;
  }

  // HTML Template theme pack (index.html, post.html, archive.html)
  const site = await getPublicSiteSettings();
  const nav = await getPublicNavigation();
  const navHtml = nav
    .flatMap((n) => [n, ...(n.children ?? [])])
    .map((n) => `<a href="${escapeHtml(n.href)}">${escapeHtml(n.label)}</a>`)
    .join(' ');

  const postArticleHtml = async (post: PublicPostDTO): Promise<string> => {
    const title = `<h1>${escapeHtml(post.title)}</h1>`;
    if (post.visibility === 'members') {
      // Members pages differ per viewer: keep them out of every cache.
      res.setHeader('Cache-Control', 'private, no-store');
      const viewer = { cookie: req.headers.cookie };
      if (!(await isMemberViewer(viewer))) {
        const signIn = `/login?next=${encodeURIComponent(req.path)}`;
        return `<article>${title}<p>${escapeHtml(post.excerpt ?? '')}</p><p><a href="${escapeHtml(signIn)}">Sign in to read</a></p></article>`;
      }
      // Signed in, but the post is restricted to a member level this viewer does not hold.
      if ((await lockPostsForViewer([post], viewer))[0]?.locked) {
        return `<article>${title}<p>${escapeHtml(post.excerpt ?? '')}</p><p>Your membership does not include this content.</p></article>`;
      }
    }
    if (post.visibility === 'password') {
      res.setHeader('Cache-Control', 'private, no-store');
      if (post.locked !== false) {
        const action = `/api/v1/content/${encodeURIComponent(post.postTypeSlug)}/${encodeURIComponent(post.id)}/unlock`;
        return `<article>${title}<p>${escapeHtml(post.excerpt ?? '')}</p><form method="post" action="${escapeHtml(action)}"><input type="hidden" name="next" value="${escapeHtml(req.path)}"><label>Password <input type="password" name="password" required autocomplete="off"></label> <button type="submit">Unlock</button></form></article>`;
      }
    }
    const after = await renderSlot('post:after-content', { path: req.path, post });
    // Visual-editor layout (Theme Builder template or the post's own design) replaces the article.
    const layout = await resolveDesignLayout(post);
    if (layout) {
      const body = layout.hasContentSlot ? blocksToHtml((await withFormsRendered(layout.contentBlocks)) as TipTapNode[], { embedsClickToLoad: post.embedsClickToLoad !== false }) : '';
      return `<article class="mayo-designed">${layout.before}${body}${layout.after}</article>${after}`;
    }
    return `<article>${title}${blocksToHtml(post.contentBlocks as TipTapNode[], { embedsClickToLoad: post.embedsClickToLoad !== false })}</article>${after}`;
  };

  const segments = req.path.split('/').filter(Boolean);
  let templateFile = 'index.html';
  let pageTitle = site.siteTitle;
  /** Publish date of the post shown, for the `{{postDate}}` token. */
  let postDate: string | null = null;
  let contentHtml = '';
  let notFound = false;
  let status = 200;
  /** Head tags from a plugin page's checked SEO (S4), printed inside </head> below. */
  let seoHead = '';

  if (segments.length === 1 && segments[0] === 'search') {
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
    const results = await searchPublishedPosts(query);
    templateFile = existsSync(join(theme.directory, 'archive.html')) ? 'archive.html' : 'index.html';
    pageTitle = query ? `Search: ${query}` : 'Search';
    // Results depend on the query string: keep them out of the page cache.
    res.setHeader('Cache-Control', 'private, no-store');
    contentHtml = results.length
      ? results
          .map(
            (p) =>
              `<article><h2><a href="/${escapeHtml(p.postTypeSlug)}/${escapeHtml(p.slug)}">${escapeHtml(p.title)}</a></h2><p>${escapeHtml(p.excerpt ?? '')}</p></article>`
          )
          .join('')
      : `<p>${query ? `No results for “${escapeHtml(query)}”.` : 'Type a word to search.'}</p>`;
    contentHtml = `<form role="search" method="get" action="/search"><input type="search" name="q" value="${escapeHtml(query)}" aria-label="Search"> <button type="submit">Search</button></form>${contentHtml}`;
  } else if (segments.length === 0) {
    const recent = await getHomeFeedPosts(undefined, 0, await getDefaultLocale());
    contentHtml = recent
      .map(
        (p) =>
          `<article><h2><a href="/${escapeHtml(p.postTypeSlug)}/${escapeHtml(p.slug)}">${escapeHtml(p.title)}</a></h2><p>${escapeHtml(p.excerpt ?? '')}</p></article>`
      )
      .join('');
  } else if (segments.length === 1) {
    const seg = segments[0]!;
    const post = (await getPublishedPostBySlug('page', seg)) ?? (await getPublishedPostBySlug('post', seg));
    if (post) {
      templateFile = existsSync(join(theme.directory, 'post.html')) ? 'post.html' : 'index.html';
      pageTitle = post.title;
      postDate = post.publishedAt;
      contentHtml = await postArticleHtml(post);
    } else {
      const archive = await getArchivePostType(seg);
      if (archive) {
        templateFile = existsSync(join(theme.directory, 'archive.html'))
          ? 'archive.html'
          : 'index.html';
        pageTitle = archive.pluralName;
        const items = await getPublishedPosts(archive.slug, 50);
        contentHtml = items
          .map(
            (p) =>
              `<article><h2><a href="/${escapeHtml(p.postTypeSlug)}/${escapeHtml(p.slug)}">${escapeHtml(p.title)}</a></h2></article>`
          )
          .join('');
      } else {
        notFound = true;
      }
    }
  } else if (segments.length === 2) {
    const post = await getPublishedPostBySlug(segments[0]!, segments[1]!);
    if (!post) {
      notFound = true;
    } else {
      templateFile = existsSync(join(theme.directory, 'post.html')) ? 'post.html' : 'index.html';
      pageTitle = post.title;
      postDate = post.publishedAt;
      contentHtml = await postArticleHtml(post);
    }
  } else {
    notFound = true;
  }

  // Nothing of the site's own here: a plugin public page may answer, inside this theme's template.
  if (notFound) {
    const page = await resolvePluginPage(new URL(req.originalUrl, 'http://localhost'), await pluginPageUser({ cookie: req.headers.cookie }), req.headers.cookie);
    if (page?.kind === 'redirect') {
      res.setHeader('Cache-Control', 'private, no-store');
      res.redirect(302, page.location);
      return;
    }
    if (!page) {
      res.status(404).send('<h1>404 Not Found</h1>');
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    status = page.status;
    templateFile = existsSync(join(theme.directory, 'post.html')) ? 'post.html' : 'index.html';
    pageTitle = page.post.seoTitle || page.post.title;
    seoHead = pluginPageSeoHead(page.post, req.path);
    contentHtml = await postArticleHtml(page.post);
  }

  const tplPath = join(theme.directory, templateFile);
  if (!existsSync(tplPath)) {
    next();
    return;
  }

  const rawTpl = readFileSync(tplPath, 'utf8');
  const [slotHead, slotBodyStart, slotBodyEnd] = await Promise.all(
    (['head', 'body:start', 'body:end'] as const).map((slot) => renderSlot(slot, { path: req.path }))
  );
  // Click-to-load embeds need the small parts script; only ship it on pages that have one.
  const embedScript = contentHtml.includes('data-mayo-embed=') ? '<script src="/__mayo/parts.js" defer></script>' : '';
  const html = injectSlots(renderTemplateTokens(rawTpl, {
    siteTitle: escapeHtml(site.siteTitle),
    siteTagline: escapeHtml(site.siteTagline),
    brandName: escapeHtml(site.brandName),
    primaryColor: escapeHtml(site.primaryColor),
    pageTitle: escapeHtml(pageTitle),
    postDate: postDate ? `<time datetime="${escapeHtml(postDate)}">${escapeHtml(formatSiteDate(postDate, site))}</time>` : '',
    navigation: navHtml,
    content: contentHtml,
  }), slotHead + seoHead, slotBodyStart, slotBodyEnd + embedScript);

  res.status(status).type('text/html; charset=utf-8').send(html);
}

/**
 * Head tags for a plugin page's checked SEO (S4) on HTML-template themes, which have no
 * MayoHead: description, canonical, Open Graph picture and Product/Breadcrumb JSON-LD,
 * all built by core from the plain fields the plugin gave.
 */
function pluginPageSeoHead(post: PublicPostDTO, pathname: string): string {
  if (!post.seo && !post.seoDescription && !post.ogImage) return '';
  const siteUrl = getEnvConfig().SITE_URL;
  const canonical = canonicalUrl(siteUrl, post.seo?.canonicalPath ?? pathname);
  const tags: string[] = [`<link rel="canonical" href="${escapeHtml(canonical)}">`];
  if (post.seoDescription) {
    tags.push(`<meta name="description" content="${escapeHtml(post.seoDescription)}">`);
    tags.push(`<meta property="og:description" content="${escapeHtml(post.seoDescription)}">`);
  }
  if (post.ogImage) {
    const image = post.ogImage.startsWith('/') ? canonicalUrl(siteUrl, post.ogImage) : post.ogImage;
    tags.push(`<meta property="og:image" content="${escapeHtml(image)}">`);
  }
  const crumbs = post.seo?.breadcrumbs.map((c) => ({ name: c.name, url: canonicalUrl(siteUrl, c.path) })) ?? [];
  const breadcrumbLd = buildBreadcrumbJsonLd(crumbs);
  if (breadcrumbLd) tags.push(`<script type="application/ld+json">${jsonLdScript(breadcrumbLd)}</script>`);
  if (post.seo?.product) {
    const image = post.seo.product.image?.startsWith('/') ? canonicalUrl(siteUrl, post.seo.product.image) : post.seo.product.image;
    const productLd = buildProductJsonLd({ ...post.seo.product, image, url: canonical });
    if (productLd) tags.push(`<script type="application/ld+json">${jsonLdScript(productLd)}</script>`);
  }
  return tags.join('');
}

// Function replacers: slot HTML may contain `$&`-style patterns.
/** Places plugin slot HTML (already sanitised) into an HTML-template theme page. */
function injectSlots(html: string, head: string, bodyStart: string, bodyEnd: string): string {
  let out = html;
  if (head) out = out.includes('</head>') ? out.replace('</head>', () => `${head}</head>`) : out;
  if (bodyStart) out = out.replace(/<body\b[^>]*>/i, (tag) => `${tag}${bodyStart}`);
  if (bodyEnd) out = out.includes('</body>') ? out.replace('</body>', () => `${bodyEnd}</body>`) : out + bodyEnd;
  return out;
}
