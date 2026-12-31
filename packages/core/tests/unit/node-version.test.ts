import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSupportedNode } from '../../src/server/services/shared/node-version.js';
// @ts-expect-error -- plain JS release script at the repo root, no type declarations
import { nextChangelog } from '../../../../scripts/release.mjs';

describe('mayo doctor Node check', () => {
  it('accepts only 24.11+ and 26.13+', () => {
    for (const v of ['24.11.0', '24.14.2', '26.13.0', '26.20.1', 'v26.13.0']) expect(isSupportedNode(v), v).toBe(true);
    for (const v of ['24.0.0', '24.10.9', '25.2.0', '26.12.9', '27.0.0', '22.20.0', 'x']) expect(isSupportedNode(v), v).toBe(false);
  });
});

describe('release inputs', () => {
  const root = join(__dirname, '../../../..');
  it('the real changelog has its entries under Unreleased and the intro sentence is whole', () => {
    const text = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
    const head = text.slice(0, text.search(/^## \[Unreleased\]/m));
    expect(head).toContain('dates it.');
    expect(head).not.toMatch(/^- /m);
    const out = nextChangelog(text, '9.9.9', '2027-01-01') as string;
    const section = out.slice(out.indexOf('## [9.9.9]'), out.indexOf('## [0.1.0]'));
    expect(section).toContain('Feeds at `/feed.xml`');
    expect(section).toContain('WordPress import');
  });
  it('the release workflow builds first, checks the package and publishes the file it checked', () => {
    const wf = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
    const build = wf.indexOf('npm run build');
    expect(build).toBeGreaterThan(-1);
    expect(build).toBeLessThan(wf.indexOf('npm pack'));
    expect(wf).toContain('package/dist/server/cli.js');
    expect(wf).toContain('download-artifact');
    expect(wf).not.toMatch(/npm publish -w/);
  });
});
