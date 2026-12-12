import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The README documents `npm run cli -- <command> --flag` and `npm start -- --port N` from the repo root.
// The root scripts call npm again, so without a trailing `--` the inner npm swallows the flags.
describe('root npm scripts', () => {
  const root = resolve(import.meta.dirname, '../../../..');

  it('pass flags through to the Mayo CLI (needs a build)', { timeout: 60_000 }, () => {
    const out = execSync('npm run cli -- --help', { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    expect(out).toContain('make:model');
  });

  it('pass flags through to `npm start`', () => {
    const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts.start).toMatch(/ --$/);
    expect(scripts.cli).toMatch(/ --$/);
  });
});
