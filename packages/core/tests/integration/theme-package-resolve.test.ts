import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const checkDir = join(repoRoot, 'site', 'theme-resolve-check');

describe('mayocms/theme resolves from a repo site folder', () => {
  afterAll(() => {
    rmSync(checkDir, { recursive: true, force: true });
  });

  it('imports the data API from site/ by walking up to the repo node_modules', () => {
    mkdirSync(checkDir, { recursive: true });
    writeFileSync(
      join(checkDir, 'check.mjs'),
      [
        "import * as theme from 'mayocms/theme';",
        "const names = ['getSite','getMenu','getPosts','getPost','search','getComments','resolveRoute','renderContent'];",
        'const missing = names.filter((name) => typeof theme[name] !== "function");',
        "if (missing.length) { console.error(missing.join(',')); process.exit(1); }",
        "console.log('THEME_API_OK');",
      ].join('\n')
    );
    const res = spawnSync(process.execPath, ['check.mjs'], { cwd: checkDir, encoding: 'utf8' });
    expect(res.stderr + res.stdout).toContain('THEME_API_OK');
    expect(res.status).toBe(0);
  });
});
