import { describe, expect, it } from 'vitest';
import { isMayoRange, satisfiesMayo } from '../../src/server/services/shared/mayo-range.js';
import { PluginManifestSchema, installPluginFromZip } from '../../src/server/services/plugins/plugin-loader.js';
import { ThemeManifestSchema } from '../../src/server/services/themes/theme-service.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';

describe('the "mayo" range in plugin.json and theme.json', () => {
  it.each([
    ['>=0.1.0', '0.1.0', true],
    ['>= 0.2', '0.1.9', false],
    ['>=0.1.0 <1', '0.9.0', true],
    ['>=0.1.0 <1', '1.0.0', false],
    ['^0.1.0', '0.1.5', true],
    ['^0.1.0', '0.2.0', false],
    ['^1.2', '1.9.0', true],
    ['~1.2.3', '1.3.0', false],
    ['1.0.0', '1.0.0', true],
  ])('%s on %s is %s', (range, version, expected) => {
    expect(satisfiesMayo(range, version)).toBe(expected);
  });

  it('refuses a range it cannot read, and keeps manifests without one valid', () => {
    expect(isMayoRange('latest')).toBe(false);
    const plugin = { slug: 'p', name: 'P', version: '1.0.0' };
    expect(PluginManifestSchema.safeParse(plugin).success).toBe(true);
    expect(PluginManifestSchema.safeParse({ ...plugin, mayo: 'latest' }).success).toBe(false);
    expect(ThemeManifestSchema.parse({ slug: 't', name: 'T', version: '1.0.0', mayo: '>=0.1.0' }).mayo).toBe('>=0.1.0');
  });

  it('refuses to install a plugin made for another Mayo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-range-'));
    const zip = new AdmZip();
    zip.addFile('future/plugin.json', Buffer.from(JSON.stringify({ slug: 'future', name: 'Future', version: '1.0.0', entry: 'index.cjs', mayo: '>=99.0.0' })));
    zip.addFile('future/index.cjs', Buffer.from('module.exports = { register() {} };'));
    await expect(installPluginFromZip({} as never, zip.toBuffer(), dir)).rejects.toMatchObject({ code: 'INCOMPATIBLE_MAYO' });
    rmSync(dir, { recursive: true, force: true });
  });
});
