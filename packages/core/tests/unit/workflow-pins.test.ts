import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const workflows = resolve(import.meta.dirname, '..', '..', '..', '..', '.github', 'workflows');

describe('GitHub Actions supply chain', () => {
  it('pins every third-party action to a full 40-character commit SHA', () => {
    const files = readdirSync(workflows).filter((f) => /\.ya?ml$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const file of files) {
      for (const line of readFileSync(join(workflows, file), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*-?\s*uses:\s*(\S+)/);
        if (!m || m[1].startsWith('./') || m[1].startsWith('docker://')) continue;
        if (!/@[0-9a-f]{40}$/.test(m[1])) bad.push(`${file}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
