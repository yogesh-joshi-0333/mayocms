import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SECURITY_SCAN_RULES } from '../../src/server/services/shared/security-scanner.js';

// The review guidelines page must list every scanner rule with the severity the scanner uses.
const repo = resolve(import.meta.dirname, '../../../..');
const docsDir = join(repo, 'docs', 'site');
const page = readFileSync(join(docsDir, 'src', 'content', 'docs', 'plugins', 'review-guidelines.mdx'), 'utf8');

describe('Review guidelines docs', () => {
  it('lists every security scanner rule with its severity, and no stale rules', () => {
    expect(SECURITY_SCAN_RULES.length).toBeGreaterThanOrEqual(7);
    const rows = [...page.matchAll(/^\| `([A-Z_]+)` \| (critical|warning) \|/gm)].map((m) => `${m[1]}:${m[2]}`);
    const expected = SECURITY_SCAN_RULES.map((r) => `${r.rule}:${r.severity}`);
    expect(rows.sort()).toEqual([...expected].sort());
  });

  it('is linked from the docs sidebar', () => {
    const config = readFileSync(join(docsDir, 'astro.config.mjs'), 'utf8');
    expect(config).toContain("slug: 'plugins/review-guidelines'");
  });
});
