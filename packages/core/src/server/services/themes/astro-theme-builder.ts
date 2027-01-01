import { fork } from 'node:child_process';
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
import { basename, join } from 'node:path';
import { getEnvConfig } from '../../config/env.js';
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

/** False on hosts that ship Mayo without its build tools (a Vercel Function): they only run compiled themes. */
export const canBuildThemes = (): Promise<boolean> =>
  Promise.all([import('astro'), import('@astrojs/node')]).then(
    () => true,
    () => false
  );

interface BuildJob {
  buildDir: string;
  packageDir: string;
  defaultThemeDir: string;
  themeComponentsDir: string;
}

const BUILD_ENV_KEYS = new Set([
  'PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'NODE_ENV', 'CI', 'NO_COLOR', 'FORCE_COLOR',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH',
]);

/** The environment of the build process: what a build needs, never the site's secrets or settings. */
export function themeBuildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && (BUILD_ENV_KEYS.has(key.toUpperCase()) || key.startsWith('ASTRO_'))) env[key] = value;
  }
  return env;
}

function runnerPath(): string {
  const file = join('server', 'services', 'themes', 'theme-build-runner.cjs');
  const built = join(PACKAGE_DIR, 'dist', file);
  return existsSync(built) ? built : join(PACKAGE_DIR, 'src', file);
}

/**
 * What a build process that ended without a reply means. Pure, so the memory
 * case is unit-tested with fixed inputs: the real out-of-memory build is
 * runner-dependent (SIGKILL, a V8 abort, or only an "out of memory" line).
 */
export function classifyThemeBuildExit(exit: {
  code: number | null;
  signal: string | null;
  stderr: string;
  timedOut: boolean;
  timeoutMs: number;
  memoryMb: number;
}): ThemeBuildError {
  const { code, signal, stderr, timedOut, timeoutMs, memoryMb } = exit;
  if (timedOut) {
    const seconds = Math.round(timeoutMs / 1000);
    return new ThemeBuildError('THEME_BUILD_TIMEOUT', `Theme build timed out after ${seconds}s.`, 504, `Build timed out after ${timeoutMs}ms`);
  }
  // A kill/abort that is not ours, or an out-of-memory line: the build ran
  // out of memory (system OOM SIGKILL, V8 heap/zone OOM abort).
  if (/out of memory|allocation failed/i.test(stderr) || signal === 'SIGKILL' || signal === 'SIGABRT' || signal === 'SIGTRAP') {
    return new ThemeBuildError(
      'THEME_BUILD_MEMORY',
      `The theme needs more memory to build than it may use (${memoryMb} MB). Install the theme ready-built (\`mayocms theme:build\` on your own computer), or raise THEME_BUILD_MEMORY_MB if the server has room.`,
      507,
      stderr
    );
  }
  return new ThemeBuildError('THEME_BUILD_FAILED', `The theme build stopped unexpectedly (${signal ?? `exit code ${code}`}).`, 422, stderr);
}

/** Runs the build in its own process; resolves once that process has ended, so its files can be removed. */
function runBuild(job: BuildJob, timeoutMs: number, memoryMb: number): Promise<void> {
  return new Promise((resolveBuild, rejectBuild) => {
    const child = fork(runnerPath(), [], {
      execArgv: [`--max-old-space-size=${memoryMb}`],
      env: themeBuildEnv(),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let reply: { error: { code: string; message: string; log: string } | null } | undefined;
    let timedOut = false;
    let stderr = '';
    child.stderr!.setEncoding('utf8').on('data', (text: string) => (stderr = (stderr + text).slice(-8000)));
    child.on('message', (message) => (reply = message as typeof reply));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      rejectBuild(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (reply && !reply.error) return resolveBuild();
      if (reply?.error) return rejectBuild(new ThemeBuildError(reply.error.code, reply.error.message, 422, reply.error.log));
      rejectBuild(classifyThemeBuildExit({ code, signal, stderr, timedOut, timeoutMs, memoryMb }));
    });
    child.send(job, () => undefined); // a child that is already gone is reported by 'close'
  });
}

export async function buildAstroTheme(
  themeDir: string,
  slug: string,
  opts?: { siteDir?: string; timeoutMs?: number; memoryMb?: number }
): Promise<AstroThemeBuild> {
  if (buildRunning) {
    throw new ThemeBuildError('THEME_BUILD_BUSY', 'Another theme is being built right now. Wait a minute, then try again.', 409);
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
    // path (C:\Users\RUNNER~1\...) on Windows; the runner compares paths, so it gets the real one.
    await runBuild(
      { buildDir: realpathSync.native(buildDir), packageDir: PACKAGE_DIR, defaultThemeDir: packageDefaultThemeDir, themeComponentsDir },
      timeoutMs,
      opts?.memoryMb ?? getEnvConfig().THEME_BUILD_MEMORY_MB
    );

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
    rmSync(buildDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (err instanceof ThemeBuildError) throw err;
    throw new ThemeBuildError(
      'THEME_BUILD_FAILED',
      err instanceof Error ? err.message : 'Theme build failed.',
      422,
      err instanceof Error ? err.stack || err.message : String(err)
    );
  } finally {
    buildRunning = false;
  }
}
