import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Task 187: the quickstart and the five tutorials are executed against the
// code in CI. This test runs scripts/quickstart-check.mjs (documented npm
// scripts and CLI commands exist, quoted Node range/port match, tutorial
// samples parse) as part of the normal suite, and proves the checker
// actually fails when a page drifts.
const repo = resolve(import.meta.dirname, '../../../..');
const CHECK = join(repo, 'scripts', 'quickstart-check.mjs');

const run = (root?: string) =>
  spawnSync(process.execPath, root ? [CHECK, root] : [CHECK], { encoding: 'utf8' });

describe('quickstart and tutorial docs (task 187)', () => {
  it('match the current CLI, package scripts and defaults', () => {
    const res = run();
    expect(res.stdout).toContain('0 problems');
    expect(res.status).toBe(0);
  });

  it('the checker fails on a drifted page', () => {
    const root = mkdtempSync(join(tmpdir(), 'mayo-quickstart-'));
    try {
      const put = (rel: string, text: string) => {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), text);
      };
      put('package.json', JSON.stringify({ engines: { node: '^24.11.0 || ^26.13.0' }, scripts: { build: 'x', cli: 'y' } }));
      put(
        'packages/core/src/server/cli.ts',
        "export const CLI_COMMANDS: Record<string, object> = {\n  doctor: {},\n  'make:plugin': {},\n};\n",
      );
      put('packages/core/src/server/config/env.ts', 'PORT: z.number().default(4444),\n');
      put('docs/site/homepage/install.sh', '#!/bin/sh\n');
      put('docs/site/homepage/install.ps1', '# installer\n');
      for (const page of [
        'docs/site/src/content/docs/getting-started.mdx',
        'docs/site/src/content/docs/install/index.mdx',
        'docs/site/src/content/docs/guides/cookbook.mdx',
        'docs/site/src/content/docs/plugins/first-plugin.mdx',
        'docs/site/src/content/docs/themes/build-a-theme.mdx',
        'docs/site/src/content/docs/guides/edit-your-site.mdx',
        'docs/site/src/content/docs/guides/wordpress-import.mdx',
        'docs/site/src/content/docs/guides/backups.mdx',
      ]) {
        put(page, '# Page\n');
      }
      // One renamed CLI command and one broken sample: both must be caught.
      put('README.md', '```sh\nnpm run cli -- doctor\nnpm run cli -- gone:command\n```\n');
      put(
        'docs/site/src/content/docs/plugins/first-plugin.mdx',
        '```js\nmodule.exports = {\n```\n',
      );
      const res = run(root);
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("CLI command 'gone:command'");
      expect(res.stdout).toContain('does not parse');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
