import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAstroTheme,
  pruneThemeBuilds,
  ThemeBuildError,
} from '../../src/server/services/themes/astro-theme-builder.js';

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

    const built = await buildAstroTheme(okDir, 'ok-theme', { siteDir });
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
});
