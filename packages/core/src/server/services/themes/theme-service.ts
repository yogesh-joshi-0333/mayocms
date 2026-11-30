/**
 * @module services/themes/theme-service.ts
 * @description WordPress-equivalent Theme Manager for mayo.
 * Discovers themes in `themes/`, installs `.zip` theme packages, switches active themes
 * in `site_settings`, and renders active custom themes (compiled Astro SSR or HTML templates).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { MayoDB } from '../../db/client.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { getSiteDir } from '../../config/paths.js';
import { siteSettings } from '../../db/schema.js';
import { publicRouteCache } from '../cache/route-cache.js';
import {
  getArchivePostType,
  getPublicNavigation,
  getPublicSiteSettings,
  getPublishedPostBySlug,
  getPublishedPosts,
} from '../content/public-content-service.js';
import { extractPackageZip } from '../shared/zip-utils.js';
import { scanPackageSecurity, type SecurityScanReport } from '../shared/security-scanner.js';
import { blocksToHtml, type TipTapNode } from '../content/tiptap-html.js';
import { buildAstroTheme, pruneThemeBuilds, themeBuildsRoot, ThemeBuildError } from './astro-theme-builder.js';

export const ThemeManifestSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/, 'Theme slug must be lowercase alphanumeric/hyphens'),
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(30),
  description: z.string().optional().default(''),
  author: z.string().optional().default('Community'),
  type: z.enum(['builtin', 'astro', 'astro-ssr', 'template']).default('template'),
  entry: z.string().optional().default('server/entry.mjs'),
  assetsDir: z.string().optional().default('assets'),
});

export type ThemeManifest = z.infer<typeof ThemeManifestSchema>;

export interface InstalledTheme {
  slug: string;
  name: string;
  version: string;
  description: string;
  author: string;
  type: 'builtin' | 'astro' | 'astro-ssr' | 'template';
  isActive: boolean;
  directory: string | null;
  entry?: string;
  assetsDir?: string;
  security?: SecurityScanReport;
}

export { ThemeError } from './theme-error.js';
import { ThemeError } from './theme-error.js';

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
      description: 'Built-in zero-JS Astro SSR theme with OpenGraph, Schema.org JSON-LD, and block components.',
      author: 'mayo',
      type: 'builtin',
      isActive: activeSlug === 'default',
      directory: null,
      security: { status: 'safe', scannedFiles: 0, findings: [] },
    },
  ];

  const root = getThemesRootDir(baseDir);
  if (!existsSync(root)) return themes;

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
        });
      }
    } catch {
      // Skip malformed theme.json
    }
  }

  return themes;
}

export async function installThemeFromZip(
  db: MayoDB,
  zipBuffer: Buffer,
  baseDir: string = getSiteDir()
): Promise<InstalledTheme> {
  const root = getThemesRootDir(baseDir);
  mkdirSync(root, { recursive: true });

  let parsedManifest: ThemeManifest | null = null;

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

    parsedManifest = parsed.data;
    return join(root, parsed.data.slug);
  });

  const installedManifest = parsedManifest as ThemeManifest | null;
  if (installedManifest?.type === 'astro') {
    const hasEntry =
      existsSync(join(targetDir, 'pages', 'index.astro')) || existsSync(join(targetDir, 'templates', 'index.astro'));
    if (!hasEntry) {
      rmSync(targetDir, { recursive: true, force: true });
      throw new ThemeError(
        'INVALID_THEME_PACKAGE',
        'An Astro theme needs templates/index.astro or pages/index.astro.',
        400
      );
    }
  }

  const security = scanPackageSecurity(targetDir, 'theme');
  if (security.status === 'blocked') {
    rmSync(targetDir, { recursive: true, force: true });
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

  const activeSlug = await getActiveThemeSlug(db);
  return {
    ...parsedManifest!,
    isActive: activeSlug === parsedManifest!.slug,
    directory: targetDir,
    security,
  };
}

export async function activateTheme(
  db: MayoDB,
  slug: string,
  baseDir: string = getSiteDir()
): Promise<InstalledTheme> {
  const installed = await listInstalledThemes(db, baseDir);
  const target = installed.find((t) => t.slug === slug);
  if (!target) {
    throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' is not installed.`, 404);
  }
  if (target.security?.status === 'blocked') {
    throw new ThemeError(
      'SECURITY_VIOLATION',
      `Theme '${slug}' failed security scan and cannot be activated.`,
      403
    );
  }

  let buildId = '';
  if (target.type === 'astro') {
    if (!target.directory) {
      throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' has no files.`, 404);
    }
    try {
      const built = await buildAstroTheme(target.directory, slug, { siteDir: baseDir });
      buildId = built.buildId;
      pruneThemeBuilds(slug, 2, baseDir);
    } catch (err) {
      if (err instanceof ThemeBuildError) {
        await upsertSetting(db, `theme_build_error:${slug}`, `${err.message}\n${err.log}`.trim(), false);
      }
      throw err;
    }
  }

  const nowIso = new Date().toISOString();
  await execTransaction(db, async (tx) => {
    await upsertSetting(tx, 'active_theme', slug, true, nowIso);
    if (buildId) await upsertSetting(tx, 'active_theme_build', buildId, false, nowIso);
    await upsertSetting(tx, `theme_build_error:${slug}`, '', false, nowIso);
  });

  publicRouteCache.invalidateAll();
  themeHandlers.clear();
  return { ...target, isActive: true };
}

async function upsertSetting(
  db: MayoDB,
  key: string,
  value: string,
  isPublic: boolean,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  await execRun(
    db
      .insert(siteSettings)
      .values({ key, value, isPublic, updatedAt: nowIso })
      .onConflictDoUpdate({
        target: siteSettings.key,
        set: { value, updatedAt: nowIso },
      })
  );
}

export async function getSetting(db: MayoDB, key: string): Promise<string | null> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
  return row?.value ?? null;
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

  const themeDir = resolve(getThemesRootDir(baseDir), slug);
  if (!existsSync(themeDir)) {
    throw new ThemeError('THEME_NOT_FOUND', `Theme '${slug}' not found.`, 404);
  }

  rmSync(themeDir, { recursive: true, force: true });
}

const themeHandlers = new Map<string, (req: Request, res: Response, next: NextFunction) => void | Promise<void>>();

async function loadThemeHandler(entryPath: string) {
  const cached = themeHandlers.get(entryPath);
  if (cached) return cached;
  const mod = (await import(pathToFileURL(entryPath).href)) as {
    handler?: (req: Request, res: Response, next: NextFunction) => void | Promise<void>;
  };
  if (typeof mod.handler !== 'function') return null;
  themeHandlers.set(entryPath, mod.handler);
  return mod.handler;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

  const theme = (await listInstalledThemes(db)).find((t) => t.slug === activeSlug);
  if (!theme || !theme.directory) {
    next();
    return;
  }

  // Serve theme static assets under /theme-assets/*
  if (req.path.startsWith('/theme-assets/')) {
    const rel = req.path.replace(/^\/theme-assets\//, '');
    const assetsRoot = resolve(theme.directory, theme.assetsDir ?? 'assets');
    const filePath = resolve(assetsRoot, rel);
    if (filePath.startsWith(assetsRoot + sep) && existsSync(filePath)) {
      res.sendFile(filePath);
      return;
    }
    res.status(404).end();
    return;
  }

  if (theme.type === 'astro') {
    const buildId = await getSetting(db, 'active_theme_build');
    const buildDir = buildId ? join(themeBuildsRoot(theme.slug), buildId) : '';
    const clientDir = buildDir ? join(buildDir, 'dist', 'client') : '';
    if (clientDir && req.path !== '/' && !req.path.startsWith('/api/')) {
      const rel = req.path.replace(/^\/+/, '');
      const filePath = resolve(clientDir, rel);
      if (rel && filePath.startsWith(resolve(clientDir) + sep) && existsSync(filePath) && statSync(filePath).isFile()) {
        res.sendFile(filePath);
        return;
      }
    }
    const entryPath = buildDir ? join(buildDir, 'dist', 'server', 'entry.mjs') : '';
    if (entryPath && existsSync(entryPath)) {
      const handler = await loadThemeHandler(entryPath);
      if (handler) {
        await handler(req, res, next);
        return;
      }
    }
    next();
    return;
  }

  // Compiled Astro SSR theme pack (trusted super-admin-installed code; enforce entry path containment)
  if (theme.type === 'astro-ssr') {
    const themeRoot = resolve(theme.directory);
    const entryPath = resolve(themeRoot, theme.entry ?? 'server/entry.mjs');
    if (entryPath.startsWith(themeRoot + sep) && existsSync(entryPath)) {
      const mod = (await import(pathToFileURL(entryPath).href)) as {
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

  const segments = req.path.split('/').filter(Boolean);
  let templateFile = 'index.html';
  let pageTitle = site.siteTitle;
  let contentHtml = '';

  if (segments.length === 0) {
    const recent = await getPublishedPosts(undefined, 12);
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
      contentHtml = `<article><h1>${escapeHtml(post.title)}</h1>${blocksToHtml(post.contentBlocks as TipTapNode[])}</article>`;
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
        res.status(404).send('<h1>404 Not Found</h1>');
        return;
      }
    }
  } else if (segments.length === 2) {
    const post = await getPublishedPostBySlug(segments[0]!, segments[1]!);
    if (!post) {
      res.status(404).send('<h1>404 Not Found</h1>');
      return;
    }
    templateFile = existsSync(join(theme.directory, 'post.html')) ? 'post.html' : 'index.html';
    pageTitle = post.title;
    contentHtml = `<article><h1>${escapeHtml(post.title)}</h1>${blocksToHtml(post.contentBlocks as TipTapNode[])}</article>`;
  }

  const tplPath = join(theme.directory, templateFile);
  if (!existsSync(tplPath)) {
    next();
    return;
  }

  const rawTpl = readFileSync(tplPath, 'utf8');
  const html = renderTemplateTokens(rawTpl, {
    siteTitle: escapeHtml(site.siteTitle),
    siteTagline: escapeHtml(site.siteTagline),
    brandName: escapeHtml(site.brandName),
    primaryColor: escapeHtml(site.primaryColor),
    pageTitle: escapeHtml(pageTitle),
    navigation: navHtml,
    content: contentHtml,
  });

  res.status(200).type('text/html; charset=utf-8').send(html);
}
