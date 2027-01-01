import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Launch docs must not drift: every sidebar slug is a real page, the upgrade
// guide only names CLI commands that exist, and the freeze/evidence docs keep
// the sections the release process relies on.
const core = resolve(import.meta.dirname, '../..');
const repo = join(core, '..', '..');
const read = (...parts: string[]) => readFileSync(join(repo, ...parts), 'utf8');
const docsDir = join(repo, 'docs', 'site', 'src', 'content', 'docs');

describe('launch docs', () => {
  it('every docs sidebar slug has a page', () => {
    const config = read('docs', 'site', 'astro.config.mjs');
    const slugs = [...config.matchAll(/slug: '([^']+)'/g)].map((m) => m[1]!);
    expect(slugs.length).toBeGreaterThan(20);
    const missing = slugs.filter(
      (s) => !existsSync(join(docsDir, `${s}.mdx`)) && !existsSync(join(docsDir, s, 'index.mdx')),
    );
    expect(missing).toEqual([]);
    expect(slugs).toContain('guides/upgrading');
  });

  it('upgrade guide names only real CLI commands', () => {
    const guide = read('docs', 'site', 'src', 'content', 'docs', 'guides', 'upgrading.mdx');
    const cli = read('packages', 'core', 'src', 'server', 'cli.ts');
    for (const cmd of ['backup:create', 'backup:restore', 'update:check', 'update:status', 'update:rollback', 'doctor']) {
      expect(guide).toContain(cmd);
      expect(cli).toContain(cmd);
    }
    expect(guide).toContain('--yes');
    expect(guide).toContain('code 4');
  });

  it('freeze checklist and evidence format keep their required sections', () => {
    const freeze = read('docs', 'freeze-qa-checklist.md');
    for (const h of ['## A. Install proof', '## B. Update proof', '## C. Backup / restore proof', '## D. Cross-OS and browser proof', '## Go / no-go']) {
      expect(freeze).toContain(h);
    }
    const evidence = read('docs', 'qa-evidence.md');
    for (const h of ['Run id', 'Commit tested', 'Exit codes', 'Does not prove', 'not measured']) {
      expect(evidence).toContain(h);
    }
  });

  it('bug report form requires the version and mayo doctor output (task 197)', () => {
    const form = read('.github', 'ISSUE_TEMPLATE', 'bug_report.yml');
    for (const id of ['version', 'doctor']) {
      const field = form.slice(form.indexOf(`id: ${id}`));
      expect(field.slice(0, field.indexOf('\n  - type:'))).toContain('required: true');
    }
    expect(form).toContain('mayo doctor');
    expect(read('SUPPORT.md')).toContain('mayo doctor');
    expect(read('docs', 'site', 'src', 'content', 'docs', 'reference', 'security-advisories.mdx')).toContain('advisories');
  });
});
