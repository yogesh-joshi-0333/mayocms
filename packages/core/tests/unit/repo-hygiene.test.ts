import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// MAYO-09: no build artefact (ZIP) is tracked in git, and .gitignore keeps it that way.
const repo = resolve(import.meta.dirname, '../../../..');

describe('repository hygiene', () => {
  it('tracks no .zip file', () => {
    let files: string[];
    try {
      files = execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).split('\n');
    } catch {
      return; // not a git checkout (installed package): nothing to check
    }
    expect(files.filter((f) => f.toLowerCase().endsWith('.zip'))).toEqual([]);
  });

  it('.gitignore ignores *.zip', () => {
    const lines = readFileSync(join(repo, '.gitignore'), 'utf8').split(/\r?\n/).map((l) => l.trim());
    expect(lines).toContain('*.zip');
  });
});
