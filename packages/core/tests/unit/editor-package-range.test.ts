import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// One package held at an exact version while the others could move gave a new installation two versions of the
// editor core; npm then refused to write the list of parts (SBOM) a release needs.
it('asks for the same range for every editor package, so an installation gets one version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
  const ranges = Object.entries(pkg.dependencies).filter(([name]) => name.startsWith('@tiptap/')).map(([, range]) => range);
  expect(ranges.length).toBeGreaterThan(4);
  expect(new Set(ranges).size).toBe(1);
});
