import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('API envelope version (API-VER-001)', () => {
  it('no hand-built envelope hard-codes a version literal', () => {
    const root = join(__dirname, '../../src/server');
    const bad = walk(root).filter((f) =>
      readFileSync(f, 'utf8').split('\n').some((l) => /timestamp[^\n]*version:\s*['"]\d+\.\d+\.\d+['"]/.test(l)),
    );
    expect(bad).toEqual([]);
  });
});
