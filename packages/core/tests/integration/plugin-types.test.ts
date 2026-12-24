import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';
import { runCli } from '../../src/server/cli.js';

// Type-checks plugin code against the published 'mayocms/plugin' types (needs `npm run build` first,
// like the other integration tests). The folder sits inside the repo so 'mayocms' resolves via the
// npm workspace link, exactly as it does from an installed site's node_modules.
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

function typecheck(dir: string): { ok: boolean; output: string } {
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        noEmit: true,
        strict: true,
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        types: ['node'],
        skipLibCheck: true,
      },
      include: ['**/*.cjs'],
    })
  );
  const r = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], { encoding: 'utf8' });
  return { ok: r.status === 0, output: `${r.stdout}${r.stderr}` };
}

describe('F16: typed plugin API (mayocms/plugin)', () => {
  let siteDir: string;

  beforeAll(() => {
    siteDir = mkdtempSync(join(PACKAGE_DIR, '.typecheck-'));
  });

  afterAll(() => {
    rmSync(siteDir, { recursive: true, force: true });
  });

  it('the scaffolded starter plugin type-checks cleanly', async () => {
    await runCli(['scaffold:plugin', 'typed-starter'], { baseDir: siteDir, dbPath: join(siteDir, 'mayo.db') });
    const res = typecheck(join(siteDir, 'plugins'));
    expect(res.output).toBe('');
    expect(res.ok).toBe(true);
  }, 60_000);

  it('catches mistakes: unknown hook, wrong payload field, filter returning a number', () => {
    const dir = join(siteDir, 'broken');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'index.cjs'),
      `// @ts-check
/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    ctx.hooks.on('save_psot', () => {});
    ctx.hooks.on('save_post', (p) => { p.postTitle.toUpperCase(); });
    ctx.filters.on('the_content', () => 42);
  },
};
`
    );
    const res = typecheck(dir);
    expect(res.ok).toBe(false);
    expect(res.output).toContain('save_psot');
    expect(res.output).toContain('postTitle');
    // TypeScript reports the last overload for the filter, so assert on the line (7), not the word 'number'.
    expect(res.output).toMatch(/index\.cjs\(7,/);
  }, 60_000);
});
