import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The Astro build toolchain (astro, @astrojs/node, vite and its native bundler) is large and is only needed when a
 * source theme is built. Loading it at start-up slows every start and breaks hosts that do not ship the bundler's native
 * part (serverless functions). Keep these imports lazy: `await import('astro')` inside the function that builds.
 */
describe('start-up does not load the build toolchain', () => {
  const root = join(import.meta.dirname, '..', '..', 'src', 'server');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (path.endsWith('.ts')) files.push(path);
    }
  };
  walk(root);

  it('has no static import of astro, @astrojs/node or vite in the server code', () => {
    const offenders = files.filter((file) => /^\s*import\s[^;]*from\s+['"](astro|@astrojs\/node|vite)(\/[^'"]*)?['"]/m.test(readFileSync(file, 'utf8')));
    expect(offenders.map((f) => f.slice(root.length))).toEqual([]);
  });
});
