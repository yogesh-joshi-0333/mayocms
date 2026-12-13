import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';

/** Commands that need no server must not load it: on Windows that cost over ten seconds. */
describe('CLI startup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mayo-cli-startup-'));
  const tracer = join(dir, 'trace.mjs');
  writeFileSync(
    tracer,
    `import { registerHooks } from 'node:module';
registerHooks({
  load(url, context, nextLoad) {
    process.stderr.write('LOADED ' + url + '\\n');
    return nextLoad(url, context);
  },
});
`
  );
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('--help loads no web server, database driver or theme builder', () => {
    const run = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(tracer).href, join(PACKAGE_DIR, 'dist', 'server', 'cli.js'), '--help'],
      { cwd: dir, env: { ...process.env, MAYO_SITE_DIR: dir }, encoding: 'utf8' }
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('mayo CLI');
    const loaded = run.stderr.split('\n').filter((line) => line.startsWith('LOADED '));
    expect(loaded.some((line) => line.includes('/dist/server/cli.js'))).toBe(true);
    const heavy = /node_modules\/(astro|express|drizzle-orm|better-sqlite3|sharp|pg|mysql2|vite)\//;
    expect(loaded.filter((line) => heavy.test(line)).slice(0, 5)).toEqual([]);
  }, 120_000);
});
