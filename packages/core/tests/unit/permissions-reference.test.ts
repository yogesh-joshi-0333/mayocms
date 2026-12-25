import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PERMISSIONS, DEFAULT_ROLES, ROLE_PERMISSION_MATRIX } from '../../src/server/services/installer/seeder.js';

// AUTH-RBAC-001: docs/reference/permissions.md is generated from the seeded registry.
// Regenerate with MAYO_WRITE_DOCS=1 npx vitest run tests/unit/permissions-reference.test.ts
const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'docs', 'reference', 'permissions.md');

function render(): string {
  const roles = DEFAULT_ROLES.map((r) => r.id);
  const lines = [
    '# Permissions reference',
    '',
    '<!-- Generated from packages/core/src/server/services/installer/seeder.ts. Do not edit by hand. -->',
    '',
    'Permissions seeded on install, and which built-in role holds each. Custom roles can combine any of them.',
    '',
    `| Permission | Description | ${roles.join(' | ')} |`,
    `| --- | --- | ${roles.map(() => '---').join(' | ')} |`,
  ];
  for (const p of DEFAULT_PERMISSIONS) {
    const cells = roles.map((r) => (ROLE_PERMISSION_MATRIX[r]?.includes(p.id) ? 'yes' : ''));
    lines.push(`| \`${p.id}\` | ${p.description} | ${cells.join(' | ')} |`);
  }
  lines.push('', '## Roles', '');
  for (const r of DEFAULT_ROLES) lines.push(`- \`${r.id}\` (${r.name}): ${r.description}`);
  return lines.join('\n') + '\n';
}

describe('permissions reference', () => {
  it('docs/reference/permissions.md matches the seeded registry', () => {
    const out = render();
    if (process.env.MAYO_WRITE_DOCS === '1') writeFileSync(FILE, out);
    expect(existsSync(FILE)).toBe(true);
    expect(readFileSync(FILE, 'utf8')).toBe(out);
  });
});
