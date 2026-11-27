import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Mayo branding consistency', () => {
  it('contains no legacy branding references in packages/', () => {
    const packagesRoot = resolve(process.cwd(), '..');
    const legacyPattern = new RegExp('astro-' + 'press|astro' + 'press', 'i');
    const matches: string[] = [];

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', 'dist', '.astro'].includes(entry.name)) continue;
        if (entry.name.startsWith('CHANGELOG')) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else {
          const buf = readFileSync(full);
          if (buf.includes(0)) continue;
          const text = buf.toString('utf8');
          if (legacyPattern.test(text)) {
            matches.push(full);
          }
        }
      }
    };

    walk(packagesRoot);
    expect(matches).toEqual([]);
  });
});
