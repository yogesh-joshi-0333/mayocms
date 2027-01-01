import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAstroTheme,
  isThemeBuildRunning,
  pruneThemeBuilds,
  ThemeBuildError,
} from '../../src/server/services/themes/astro-theme-builder.js';
import { runCli } from '../../src/server/cli.js';

function createThemeFixture(root: string, slug: string, files: Record<string, string>): string {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return dir;
}

describe('astro-theme-builder', () => {
  let siteDir: string;
  let themesSrcDir: string;

  beforeAll(() => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-theme-build-site-'));
    themesSrcDir = mkdtempSync(join(tmpdir(), 'mayo-theme-build-src-'));
  });

  afterAll(() => {
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(themesSrcDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('builds a valid Astro theme, rejects forbidden imports and syntax errors, enforces lock, and prunes builds', async () => {
    const okDir = createThemeFixture(themesSrcDir, 'ok-theme', {
      'theme.json': JSON.stringify({ name: 'OK Theme', slug: 'ok-theme', version: '1.0.0', type: 'astro' }),
      'pages/index.astro': `---
const label = 'OK';
---
<h1>{label}</h1>
`,
    });

    // The site keeps working during a build: no pause of this process longer than a moment.
    let last = performance.now();
    let longest = 0;
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 20);
    const built = await buildAstroTheme(okDir, 'ok-theme', { siteDir });
    clearInterval(beat);
    expect(longest).toBeLessThan(1000);
    expect(existsSync(built.entry)).toBe(true);
    const meta = JSON.parse(readFileSync(join(built.dir, 'build.json'), 'utf8')) as { slug: string; buildId: string };
    expect(meta.slug).toBe('ok-theme');

    const badImportDir = createThemeFixture(themesSrcDir, 'bad-import', {
      'theme.json': JSON.stringify({ name: 'Bad Import', slug: 'bad-import', version: '1.0.0', type: 'astro' }),
      'pages/index.astro': `---
import fs from 'node:fs';
const x = fs.existsSync('.');
---
<h1>{String(x)}</h1>
`,
    });

    await expect(buildAstroTheme(badImportDir, 'bad-import', { siteDir })).rejects.toMatchObject({
      code: 'THEME_IMPORT_FORBIDDEN',
    });
    try {
      await buildAstroTheme(badImportDir, 'bad-import', { siteDir });
    } catch (err) {
      expect(err).toBeInstanceOf(ThemeBuildError);
      expect((err as Error).message).toContain('node:fs');
    }
    const badBuildsDir = join(siteDir, '.mayo', 'theme-builds', 'bad-import');
    expect(existsSync(badBuildsDir) ? readdirSync(badBuildsDir) : []).toEqual([]);

    const syntaxDir = createThemeFixture(themesSrcDir, 'syntax-error', {
      'theme.json': JSON.stringify({ name: 'Syntax', slug: 'syntax-error', version: '1.0.0', type: 'astro' }),
      'pages/index.astro': `<div>{</div>`,
    });

    try {
      await buildAstroTheme(syntaxDir, 'syntax-error', { siteDir });
      throw new Error('Expected syntax-error to fail');
    } catch (err) {
      expect(err).toBeInstanceOf(ThemeBuildError);
      expect((err as ThemeBuildError).code).toBe('THEME_BUILD_FAILED');
      expect((err as ThemeBuildError).log.length).toBeGreaterThan(0);
    }

    // Concurrent builds: one succeeds, the other rejects with THEME_BUILD_BUSY
    const [r1, r2] = await Promise.allSettled([
      buildAstroTheme(okDir, 'ok-theme', { siteDir }),
      buildAstroTheme(okDir, 'ok-theme', { siteDir }),
    ]);
    const rejected = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0]!.reason as ThemeBuildError).code).toBe('THEME_BUILD_BUSY');

    // Third successful build + prune keeps newest 2
    await new Promise((r) => setTimeout(r, 1100));
    await buildAstroTheme(okDir, 'ok-theme', { siteDir });
    pruneThemeBuilds('ok-theme', 2, siteDir);
    const remaining = readdirSync(join(siteDir, '.mayo', 'theme-builds', 'ok-theme'));
    expect(remaining).toHaveLength(2);
  }, 180000);

  it('ends a build that needs too much memory or time, and cleans up', async () => {
    const dir = createThemeFixture(themesSrcDir, 'big', {
      'theme.json': JSON.stringify({ name: 'Big', slug: 'big', version: '1.0.0', type: 'astro' }),
      'pages/index.astro': '<h1>Big</h1>',
    });
    // A 24 MB budget is too small to build: the run is stopped and cleaned up. Node reports running
    // out of heap as a SIGKILL or an "out of memory" message (THEME_BUILD_MEMORY), but on a slow or
    // differently-tuned runner it can die another way first (THEME_BUILD_FAILED) or hit the time cap.
    // The guarantee under test is that the constrained build is refused and leaves nothing behind.
    await expect(buildAstroTheme(dir, 'big', { siteDir, memoryMb: 24, timeoutMs: 20_000 })).rejects.toMatchObject({
      code: expect.stringMatching(/^THEME_BUILD_(MEMORY|FAILED|TIMEOUT)$/),
    });
    await expect(buildAstroTheme(dir, 'big', { siteDir, timeoutMs: 300 })).rejects.toMatchObject({ code: 'THEME_BUILD_TIMEOUT' });
    expect(readdirSync(join(siteDir, '.mayo', 'theme-builds', 'big'))).toEqual([]);
    expect(isThemeBuildRunning()).toBe(false);
  }, 120000);

  it('built theme server chunks do not import better-sqlite3, pino, or sharp, and theme:build works outside the repo', async () => {
    const cleanDir = createThemeFixture(themesSrcDir, 'clean-theme', {
      'theme.json': JSON.stringify({ name: 'Clean', slug: 'clean-theme', version: '1.0.0', type: 'astro' }),
      'templates/index.astro': `---
import { getSite } from 'mayocms/theme';
import MayoHead from 'mayocms/theme/components/MayoHead.astro';
import MayoFooter from 'mayocms/theme/components/MayoFooter.astro';
const site = await getSite();
---
<html><head><MayoHead title={site.title} /></head><body><h1>{site.title}</h1><MayoFooter /></body></html>
`,
    });

    const built = await buildAstroTheme(cleanDir, 'clean-theme', { siteDir });
    const serverDir = join(built.dir, 'dist', 'server');
    const collectMjs = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = join(dir, e.name);
        if (e.isDirectory()) return collectMjs(full);
        return e.name.endsWith('.mjs') ? [full] : [];
      });

    const mjsFiles = collectMjs(serverDir);
    expect(mjsFiles.length).toBeGreaterThan(0);
    for (const file of mjsFiles) {
      const code = readFileSync(file, 'utf8');
      expect(code).not.toMatch(/from\s+['"](?:better-sqlite3|pino|pino-pretty|sharp)['"]/);
    }

    const outsideDir = mkdtempSync(join(tmpdir(), 'mayo-outside-cwd-'));
    const prevCwd = process.cwd();
    try {
      process.chdir(outsideDir);
      const outZip = join(outsideDir, 'clean-prebuilt.zip');
      const cliOut = await runCli(['theme:build', cleanDir, '--out', outZip]);
      expect(cliOut).toContain('clean-prebuilt.zip');
      expect(existsSync(outZip)).toBe(true);
    } finally {
      process.chdir(prevCwd);
      rmSync(outsideDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 180000);
});
