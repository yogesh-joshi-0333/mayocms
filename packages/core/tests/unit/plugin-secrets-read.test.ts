import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isValidPluginPermission, describePermissionPlainEnglish } from '../../src/server/services/plugins/plugin-permissions.js';

describe('secrets:read permission', () => {
  it('is a valid permission with a plain-English description', () => {
    expect(isValidPluginPermission('secrets:read')).toBe(true);
    expect(isValidPluginPermission('secrets:read:other')).toBe(false);
    expect(describePermissionPlainEnglish('secrets:read')).toMatch(/its own stored secrets/);
  });

  it('is offered to the sandbox as ctx.secrets.get and checked on the host before the secret is read', () => {
    const runner = readFileSync(new URL('../../src/server/services/shared/plugin-runner.cjs', import.meta.url), 'utf8');
    expect(runner).toMatch(/secrets: Object\.freeze\(\{[\s\S]*callHostApi\('secrets\.get'/);
    const loader = readFileSync(new URL('../../src/server/services/plugins/plugin-loader.ts', import.meta.url), 'utf8');
    const block = loader.slice(loader.indexOf("method === 'secrets.get'"));
    // The permission is checked first, and the key is built from the plugin's own slug (not from the arguments).
    expect(block.indexOf("requirePerm('secrets:read')")).toBeGreaterThan(-1);
    expect(block.indexOf("requirePerm('secrets:read')")).toBeLessThan(block.indexOf('readPluginSecret(db, slug, name)'));
  });
});
