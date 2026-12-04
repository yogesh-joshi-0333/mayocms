import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pluginManifestJsonSchema, PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';

// P0-2: the published JSON Schema (docs/plugins/plugin.schema.json) matches the code, and v1 manifests still parse.
describe('plugin.json schema', () => {
  it('the published schema is up to date (run "npm run plugin:schema -w mayocms" after a build)', () => {
    const published = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/plugins/plugin.schema.json', import.meta.url)), 'utf8')) as unknown;
    expect(published).toEqual(JSON.parse(JSON.stringify(pluginManifestJsonSchema())));
  });

  it('accepts a v1 manifest and manifestVersion 2', () => {
    expect(PluginManifestSchema.safeParse({ slug: 'old', name: 'Old', version: '1.0.0', permissions: ['hooks:save_post'] }).success).toBe(true);
    expect(PluginManifestSchema.safeParse({ manifestVersion: 2, slug: 'new', name: 'New', version: '2.0.0' }).success).toBe(true);
    expect(PluginManifestSchema.safeParse({ manifestVersion: 3, slug: 'x', name: 'X', version: '1' }).success).toBe(false);
  });
});
