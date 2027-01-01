import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { UpdateSettingsSchema } from '../../src/server/services/system/site-settings-schema.js';

// Task 186: docs/reference/settings.md is generated from the settings schema,
// so a new setting without a reference row fails CI. The "What it does" text
// is the comment above each key in the schema file.
// Regenerate with MAYO_WRITE_DOCS=1 npx vitest run tests/unit/settings-reference.test.ts
const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, '..', '..', '..', '..', 'docs', 'reference', 'settings.md');
const SCHEMA = join(here, '..', '..', 'src', 'server', 'services', 'system', 'site-settings-schema.ts');

function render(): string {
  const source = readFileSync(SCHEMA, 'utf8');
  const notes = new Map<string, string>();
  for (const m of source.matchAll(/\/\*\* (.+?) \*\/\n {2}([a-zA-Z][a-zA-Z0-9_]*):/g)) {
    notes.set(m[2]!, m[1]!.replace(/\|/g, '\\|'));
  }
  const lines = [
    '# Settings reference',
    '',
    '<!-- Generated from packages/core/src/server/services/system/site-settings-schema.ts. Do not edit by hand. -->',
    '',
    'Every site setting `PUT`/`PATCH /api/v1/settings` accepts (and settings import validates the same way).',
    'Environment variables are on the Configuration page of the docs site.',
    '',
    '| Setting | What it does |',
    '| --- | --- |',
  ];
  for (const key of Object.keys(UpdateSettingsSchema.shape)) {
    lines.push(`| \`${key}\` | ${notes.get(key) ?? ''} |`);
  }
  return lines.join('\n') + '\n';
}

describe('settings reference', () => {
  it('docs/reference/settings.md matches the settings schema', () => {
    expect(Object.keys(UpdateSettingsSchema.shape).length).toBeGreaterThan(40);
    const out = render();
    if (process.env.MAYO_WRITE_DOCS === '1') writeFileSync(FILE, out);
    expect(existsSync(FILE)).toBe(true);
    expect(readFileSync(FILE, 'utf8')).toBe(out);
  });
});
