/**
 * The plugin `init` hook must carry the installed Mayo version, read from
 * package.json, so a version bump cannot leave plugins seeing an old
 * hard-coded release. Booting the whole app for this one emit is an
 * integration test's job; this guards the wiring at the source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('version hard-codes', () => {
  it('app emits init with getMayoVersion(), not a literal version', () => {
    const app = readFileSync(join(import.meta.dirname, '../../src/server/app.ts'), 'utf8');
    expect(app).toContain("pluginEngine.hooks.emit('init', { version: getMayoVersion() })");
    expect(app).not.toMatch(/emit\('init', \{ version: '\d+\.\d+\.\d+' \}\)/);
  });
});
