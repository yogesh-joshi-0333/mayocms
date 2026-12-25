import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { getSiteDir, PACKAGE_DIR } from '../../config/paths.js';
import { routerPageSource } from './astro-router-template.js';
import { ThemeError } from './theme-error.js';

export interface AstroThemeBuild {
  buildId: string;
  dir: string;
  entry: string;
  clientDir: string;
}

export class ThemeBuildError extends ThemeError {
  public readonly log: string;

  constructor(code: string, message: string, httpStatus: number, log = '') {
    super(code, message, httpStatus);
    this.name = 'ThemeBuildError';
    this.log = truncateLog(log, 40);
  }
}

function truncateLog(text: string, maxLines: number): string {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  return lines.slice(0, maxLines).join('\n');
}

let buildRunning = false;

export function isThemeBuildRunning(): boolean {
  return buildRunning;
}

function utcTimestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    String(d.getUTCFullYear()) +
    p(d.getUTCMonth() + 1) +
    p(d.getUTCDate()) +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    p(d.getUTCSeconds())
  );
}

function hashThemeFiles(dir: string): string {
  const hash = createHash('sha256');
  const walk = (current: string, prefix: string) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        hash.update(rel);
        hash.update(readFileSync(full));
      }
    }
  };
  walk(dir, '');
  return hash.digest('hex').slice(0, 8);
}

function isAllowedImport(id: string): boolean {
  if (id.startsWith('\0') || id.startsWith('/@')) return true;
  if (id.startsWith('./') || id.startsWith('../') || id.startsWith('/')) return true;
  if (/^[a-zA-Z]:[\\/]/.test(id)) return true;
  if (id === 'astro' || id.startsWith('astro/') || id.startsWith('astro:')) return true;
  if (id === 'mayocms/theme' || id.startsWith('mayocms/theme/components/')) return true;
  return false;
}

function getMayoVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function getThemeVersion(themeDir: string): string {
  try {
    const manifest = JSON.parse(readFileSync(join(themeDir, 'theme.json'), 'utf8')) as { version?: string };
    return manifest.version ?? '1.0.0';
  } catch {
    return '1.0.0';
  }
}

export function getThemeBuildsDir(slug: string, siteDir: string = getSiteDir()): string {
  return join(siteDir, '.mayo', 'theme-builds', slug);
}

export function pruneThemeBuilds(slug: string, keep = 2, siteDir: string = getSiteDir()): void {
  const buildsRoot = getThemeBuildsDir(slug, siteDir);
  if (!existsSync(buildsRoot)) return;
  const entries = readdirSync(buildsRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const full = join(buildsRoot, e.name);
      return { name: e.name, full, mtimeMs: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.name.localeCompare(a.name) || b.mtimeMs - a.mtimeMs);

  for (const stale of entries.slice(Math.max(keep, 0))) {
    rmSync(stale.full, { recursive: true, force: true });
  }
}

const loadAstroToolchain = () => Promise.all([import('astro'), import('@astrojs/node')]);

/** False on hosts that ship Mayo without its build tools (a Vercel Function): they only run compiled themes. */
export const canBuildThemes = (): Promise<boolean> =>
  loadAstroToolchain().then(
    () => true,
    () => false
  );

export async function buildAstroTheme(
  themeDir: string,
  slug: string,
  opts?: { siteDir?: string; timeoutMs?: number }
): Promise<AstroThemeBuild> {
  if (buildRunning) {
    throw new ThemeBuildError('THEME_BUILD_BUSY', 'Another theme build is already running.', 409);
  }

  buildRunning = true;
  const siteDir = opts?.siteDir ?? getSiteDir();
  const timeoutMs = opts?.timeoutMs ?? 120_000;
  const buildId = `${utcTimestamp()}-${hashThemeFiles(themeDir)}`;
  const rawBuildsRoot = getThemeBuildsDir(slug, siteDir);
  mkdirSync(rawBuildsRoot, { recursive: true });
  const buildsRoot = realpathSync.native(rawBuildsRoot);
  const buildDir = join(buildsRoot, buildId);
  const srcDir = join(buildDir, 'src');
  const distDir = join(buildDir, 'dist');
  let forbiddenImportError: ThemeBuildError | null = null;

  try {
    mkdirSync(srcDir, { recursive: true });
    cpSync(themeDir, srcDir, {
      recursive: true,
      filter: (src) => {
        const name = basename(src);
        return name !== 'node_modules' && !name.startsWith('.');
      },
    });

    const routerPath = join(srcDir, 'pages', '[...slug].astro');
    const defaultThemeCopyDir = join(buildDir, '_default');
    const packageDefaultThemeDir = join(PACKAGE_DIR, 'themes', 'default');
    if (!existsSync(routerPath)) {
      mkdirSync(join(srcDir, 'pages'), { recursive: true });
      cpSync(packageDefaultThemeDir, defaultThemeCopyDir, { recursive: true });
      writeFileSync(routerPath, routerPageSource({ defaultTemplatesDir: '../../_default/templates' }), 'utf8');
    }

    const themeComponentsDist = join(PACKAGE_DIR, 'dist', 'server', 'theme-components');
    const themeComponentsSrc = join(PACKAGE_DIR, 'src', 'server', 'theme-components');
    const themeComponentsDir = existsSync(themeComponentsDist) ? themeComponentsDist : themeComponentsSrc;

    // Vite reports real long paths (C:/Users/runneradmin/...) while tmpdir() may be an 8.3 short
    // path (C:\Users\RUNNER~1\...) on Windows; compare real, case-folded paths or nothing matches.
    const normPath = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
    const realBuildDir = realpathSync.native(buildDir);
    const resolvedSrcDir = normPath(join(realBuildDir, 'src'));
    const resolvedDefaultCopyDir = normPath(join(realBuildDir, '_default'));

    const importGuardPlugin = {
      name: 'mayo-theme-import-guard',
      enforce: 'pre' as const,
      async resolveId(this: { resolve: (source: string, importer?: string, opts?: { skipSelf?: boolean }) => Promise<unknown> }, id: string, importer?: string) {
        const isAstroRuntime =
          id === 'astro' ||
          id.startsWith('astro/') ||
          id === '@astrojs/node' ||
          id.startsWith('@astrojs/node/');

        if (!importer) {
          if (isAstroRuntime) {
            return this.resolve(id, join(PACKAGE_DIR, 'package.json'), { skipSelf: true });
          }
          return null;
        }
        const rawImporter = resolve(importer.split('?')[0]!);
        const cleanImporter = normPath(rawImporter);
        if (cleanImporter.startsWith(resolvedDefaultCopyDir) && (id.startsWith('./') || id.startsWith('../'))) {
          const targetInCopy = resolve(dirname(rawImporter), id);
          if (!normPath(targetInCopy).startsWith(resolvedDefaultCopyDir)) {
            const rel = relative(join(realBuildDir, '_default'), targetInCopy);
            return this.resolve(resolve(packageDefaultThemeDir, rel), importer, { skipSelf: true });
          }
        }
        if (id === 'mayocms/theme') {
          return { id, external: true };
        }
        if (cleanImporter.startsWith(resolvedSrcDir) && !isAllowedImport(id)) {
          forbiddenImportError = new ThemeBuildError(
            'THEME_IMPORT_FORBIDDEN',
            `Theme imports "${id}" — themes may only import relative files, "astro" and "mayocms/theme".`,
            422,
            `Forbidden import "${id}" in ${cleanImporter}`
          );
          throw forbiddenImportError;
        }
        if (isAstroRuntime) {
          const direct = await this.resolve(id, importer, { skipSelf: true });
          if (direct) return direct;
          return this.resolve(id, join(PACKAGE_DIR, 'package.json'), { skipSelf: true });
        }
        return null;
      },
    };

    // Loaded only now: the Astro build toolchain is large and not needed unless a source theme is built.
    const [{ build: astroBuild }, { default: node }] = await loadAstroToolchain();
    const buildPromise = astroBuild({
      root: buildDir,
      srcDir: './src',
      publicDir: './src/public',
      outDir: './dist',
      output: 'server',
      adapter: node({ mode: 'middleware' }),
      base: '/',
      logLevel: 'silent',
      vite: {
        ssr: {
          external: [
            'mayocms',
            'mayocms/theme',
            'better-sqlite3',
            'pg',
            'argon2',
            'sharp',
            'pino',
            'pino-pretty',
            'thread-stream',
          ],
        },
        build: {
          assetsInlineLimit: 0,
        },
        resolve: {
          alias: {
            'mayocms/theme/components': themeComponentsDir,
          },
        },
        plugins: [importGuardPlugin],
      },
    });

    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(
          new ThemeBuildError(
            'THEME_BUILD_TIMEOUT',
            `Theme build timed out after ${Math.round(timeoutMs / 1000)}s.`,
            504,
            `Build timed out after ${timeoutMs}ms`
          )
        );
      }, timeoutMs);
    });

    try {
      await Promise.race([buildPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    const capturedForbidden = forbiddenImportError as ThemeBuildError | null;
    if (capturedForbidden) {
      throw new ThemeBuildError(
        'THEME_IMPORT_FORBIDDEN',
        capturedForbidden.message,
        422,
        capturedForbidden.log
      );
    }

    const entry = join(distDir, 'server', 'entry.mjs');
    const clientDir = join(distDir, 'client');
    writeFileSync(
      join(buildDir, 'build.json'),
      JSON.stringify(
        {
          buildId,
          slug,
          version: getThemeVersion(themeDir),
          builtAt: new Date().toISOString(),
          mayoVersion: getMayoVersion(),
        },
        null,
        2
      ),
      'utf8'
    );

    return { buildId, dir: buildDir, entry, clientDir };
  } catch (err) {
    rmSync(buildDir, { recursive: true, force: true });
    const capturedForbidden = forbiddenImportError as ThemeBuildError | null;
    if (capturedForbidden) {
      throw new ThemeBuildError(
        'THEME_IMPORT_FORBIDDEN',
        capturedForbidden.message,
        422,
        capturedForbidden.log
      );
    }
    if (err instanceof ThemeBuildError) {
      throw err;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    throw new ThemeBuildError(
      'THEME_BUILD_FAILED',
      err instanceof Error ? err.message : 'Theme build failed.',
      422,
      msg
    );
  } finally {
    buildRunning = false;
  }
}
