/**
 * @module services/themes/astro-theme-builder.ts
 * @description Copies an Astro source theme and builds it in a forked Node process
 * so a slow build cannot freeze the server that is serving the live site.
 */

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_DIR, getSiteDir } from '../../config/paths.js';
import { ThemeError } from './theme-service.js';
import { routerPageSource } from './astro-router-template.js';

export class ThemeBuildError extends ThemeError {
  public readonly log: string;

  constructor(code: string, message: string, httpStatus: number, log = '') {
    const lines = log.split(/\r?\n/).filter((line) => line.length > 0).slice(0, 40);
    super(code, message, httpStatus);
    this.name = 'ThemeBuildError';
    this.log = lines.join('\n');
  }
}

export interface AstroThemeBuild {
  buildId: string;
  dir: string;
  entry: string;
  clientDir: string;
}

let buildRunning = false;

export function isThemeBuildRunning(): boolean {
  return buildRunning;
}

function childScriptPath(): string {
  const js = fileURLToPath(new URL('./astro-theme-build-child.js', import.meta.url));
  if (existsSync(js)) return js;
  return fileURLToPath(new URL('./astro-theme-build-child.ts', import.meta.url));
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

function hashTheme(themeDir: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        hash.update(relative(themeDir, full).replace(/\\/g, '/'));
        hash.update(readFileSync(full));
      }
    }
  };
  walk(themeDir);
  return hash.digest('hex').slice(0, 8);
}

function hasAstroInstalled(start: string): boolean {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'node_modules', 'astro'))) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  return false;
}

function shouldCopy(src: string): boolean {
  const name = basename(src);
  return name !== 'node_modules' && !name.startsWith('.');
}

function tail(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .slice(-40)
    .join('\n');
}

function runChild(configPath: string, timeoutMs: number): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [childScriptPath(), configPath], {
      cwd: dirname(configPath),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    const take = (buf: Buffer) => {
      chunks.push(buf);
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      child.kill();
      reject(new ThemeBuildError('THEME_BUILD_TIMEOUT', 'Theme build timed out.', 504, tail(Buffer.concat(chunks).toString('utf8'))));
    }, timeoutMs);
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new ThemeBuildError('THEME_BUILD_FAILED', err.message, 422));
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

export function themeBuildsRoot(slug: string, siteDir: string = getSiteDir()): string {
  return join(siteDir, '.mayo', 'theme-builds', slug);
}

export async function buildAstroTheme(
  themeDir: string,
  slug: string,
  opts: { siteDir?: string; timeoutMs?: number } = {}
): Promise<AstroThemeBuild> {
  if (buildRunning) {
    throw new ThemeBuildError('THEME_BUILD_BUSY', 'Another theme build is already running.', 409);
  }
  buildRunning = true;
  const siteDir = opts.siteDir ?? getSiteDir();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const digest = hashTheme(themeDir);
  let buildId = `${stamp()}-${digest}`;
  let dir = join(themeBuildsRoot(slug, siteDir), buildId);
  while (existsSync(dir)) {
    await new Promise((r) => setTimeout(r, 1100));
    buildId = `${stamp()}-${digest}`;
    dir = join(themeBuildsRoot(slug, siteDir), buildId);
  }
  const srcDir = join(dir, 'src');
  const outDir = join(dir, 'dist');
  try {
    mkdirSync(srcDir, { recursive: true });
    cpSync(themeDir, srcDir, { recursive: true, filter: shouldCopy });
    mkdirSync(join(srcDir, 'pages'), { recursive: true });
    mkdirSync(join(srcDir, 'templates'), { recursive: true });
    mkdirSync(join(srcDir, 'public'), { recursive: true });
    if (!hasAstroInstalled(dir) && existsSync(join(PACKAGE_DIR, 'node_modules', 'astro'))) {
      symlinkSync(join(PACKAGE_DIR, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const routerPath = join(srcDir, 'pages', '[...slug].astro');
    if (!existsSync(routerPath)) {
      const defaultTemplates = join(PACKAGE_DIR, 'themes', 'default', 'templates');
      writeFileSync(routerPath, routerPageSource({ defaultTemplatesDir: defaultTemplates }));
    }
    const configPath = join(dir, 'build-config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        root: dir,
        srcDir,
        publicDir: join(srcDir, 'public'),
        outDir,
        buildRoot: dir,
        modulesDir: join(PACKAGE_DIR, 'node_modules'),
      })
    );
    const { code, output } = await runChild(configPath, timeoutMs);
    const log = tail(output);
    if (code === 2) {
      throw new ThemeBuildError(
        'THEME_IMPORT_FORBIDDEN',
        log.split('\n').find((line) => line.includes('themes may only import')) ?? log,
        422,
        log
      );
    }
    if (code !== 0 || !existsSync(join(outDir, 'server', 'entry.mjs'))) {
      throw new ThemeBuildError('THEME_BUILD_FAILED', log || 'Theme build failed.', 422, log);
    }
    const manifestPath = join(themeDir, 'theme.json');
    let version = '0.0.0';
    if (existsSync(manifestPath)) {
      try {
        version = String((JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: string }).version ?? version);
      } catch {
        version = '0.0.0';
      }
    }
    const mayoVersion = String((JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0');
    writeFileSync(
      join(dir, 'build.json'),
      JSON.stringify({ buildId, slug, version, builtAt: new Date().toISOString(), mayoVersion }, null, 2)
    );
    return {
      buildId,
      dir,
      entry: join(outDir, 'server', 'entry.mjs'),
      clientDir: join(outDir, 'client'),
    };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    const parent = dirname(dir);
    if (existsSync(parent) && readdirSync(parent).length === 0) rmSync(parent, { recursive: true, force: true });
    throw err;
  } finally {
    buildRunning = false;
  }
}

export function pruneThemeBuilds(slug: string, keep = 2, siteDir: string = getSiteDir()): void {
  const root = themeBuildsRoot(slug, siteDir);
  if (!existsSync(root)) return;
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of dirs.slice(0, Math.max(0, dirs.length - keep))) {
    rmSync(join(root, name), { recursive: true, force: true });
  }
}
