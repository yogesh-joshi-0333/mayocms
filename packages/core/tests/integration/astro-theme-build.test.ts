import { describe, it, expect, afterAll } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAstroTheme,
  pruneThemeBuilds,
  ThemeBuildError,
} from '../../src/server/services/themes/astro-theme-builder.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const siteDir = join(repoRoot, 'site', 'astro-build-tests');

function writeTheme(slug: string, files: Record<string, string>): string {
  const dir = join(siteDir, 'themes', slug);
  rmSync(dir, { recursive: true, force: true });
  for (const [rel, body] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
  return dir;
}

describe('Astro theme builder', () => {
  afterAll(() => {
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it(
    'builds a source theme, rejects forbidden imports and syntax errors, locks, and prunes',
    async () => {
      rmSync(siteDir, { recursive: true, force: true });
      const okDir = writeTheme('ok-theme', {
        'theme.json': JSON.stringify({ slug: 'ok-theme', name: 'OK', version: '1.0.0', type: 'astro' }),
        'pages/index.astro': `---
import { getSite } from 'mayocms/theme';
const site = await getSite();
---
<h1>OK {site.title}</h1>
`,
      });
      const built = await buildAstroTheme(okDir, 'ok-theme', { siteDir, timeoutMs: 120_000 });
      expect(existsSync(join(built.dir, 'dist', 'server', 'entry.mjs'))).toBe(true);
      const serverFiles = readdirSync(join(built.dir, 'dist', 'server'), { recursive: true }).map(String);
      const bundled = serverFiles
        .filter((name) => name.endsWith('.mjs'))
        .map((name) => readFileSync(join(built.dir, 'dist', 'server', name), 'utf8'))
        .join('\n');
      expect(bundled).toContain('mayocms/theme');
      expect(JSON.parse(readFileSync(join(built.dir, 'build.json'), 'utf8')).slug).toBe('ok-theme');

      const badDir = writeTheme('bad-import', {
        'theme.json': JSON.stringify({ slug: 'bad-import', name: 'Bad', version: '1.0.0', type: 'astro' }),
        'pages/index.astro': `---
import fs from 'node:fs';
const exists = fs.existsSync('.');
---
<p>{exists}</p>
`,
      });
      await expect(buildAstroTheme(badDir, 'bad-import', { siteDir, timeoutMs: 120_000 })).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(ThemeBuildError);
        expect((err as ThemeBuildError).code).toBe('THEME_IMPORT_FORBIDDEN');
        expect((err as ThemeBuildError).message).toContain('node:fs');
        return true;
      });
      expect(existsSync(join(siteDir, '.mayo', 'theme-builds', 'bad-import'))).toBe(false);

      const syntaxDir = writeTheme('syntax-error', {
        'theme.json': JSON.stringify({ slug: 'syntax-error', name: 'Syntax', version: '1.0.0', type: 'astro' }),
        'pages/index.astro': "---\nimport Missing from '../Missing.astro';\n---\n<Missing />\n",
      });
      await expect(buildAstroTheme(syntaxDir, 'syntax-error', { siteDir, timeoutMs: 120_000 })).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(ThemeBuildError);
        expect((err as ThemeBuildError).code).toBe('THEME_BUILD_FAILED');
        expect((err as ThemeBuildError).log.length).toBeGreaterThan(0);
        return true;
      });

      const pair = await Promise.allSettled([
        buildAstroTheme(okDir, 'ok-theme', { siteDir, timeoutMs: 120_000 }),
        buildAstroTheme(okDir, 'ok-theme', { siteDir, timeoutMs: 120_000 }),
      ]);
      const codes = pair.map((result) => (result.status === 'fulfilled' ? 'ok' : (result.reason as ThemeBuildError).code)).sort();
      expect(codes).toEqual(['THEME_BUILD_BUSY', 'ok']);

      await buildAstroTheme(okDir, 'ok-theme', { siteDir, timeoutMs: 120_000 });
      await buildAstroTheme(okDir, 'ok-theme', { siteDir, timeoutMs: 120_000 });
      await buildAstroTheme(okDir, 'ok-theme', { siteDir, timeoutMs: 120_000 });
      pruneThemeBuilds('ok-theme', 2, siteDir);
      const left = readdirSync(join(siteDir, '.mayo', 'theme-builds', 'ok-theme'));
      expect(left.length).toBe(2);
    },
    300_000
  );
});
