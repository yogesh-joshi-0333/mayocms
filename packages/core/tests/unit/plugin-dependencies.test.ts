import { describe, expect, it } from 'vitest';
import { PluginManifestSchema, type PluginManifest } from '../../src/server/services/plugins/plugin-loader.js';
import {
  activeDependents,
  dependentsBlocking,
  missingRequirements,
  requirementOrder,
} from '../../src/server/services/plugins/plugin-dependencies.js';

const plugin = (slug: string, version: string, isActive: boolean, requires?: PluginManifest['requires']) => ({
  isActive,
  manifest: PluginManifestSchema.parse({ slug, name: slug.toUpperCase(), version, requires }),
});

describe('plugin.json requires', () => {
  it('accepts slug + optional version range and refuses a bad range', () => {
    expect(PluginManifestSchema.safeParse({ slug: 'a', name: 'A', version: '1.0.0', requires: [{ slug: 'shop', version: '>=1.2 <2' }, { slug: 'base' }] }).success).toBe(true);
    expect(PluginManifestSchema.safeParse({ slug: 'a', name: 'A', version: '1.0.0', requires: [{ slug: 'shop', version: 'latest' }] }).success).toBe(false);
    expect(PluginManifestSchema.safeParse({ slug: 'a', name: 'A', version: '1.0.0', requires: [{ slug: 'Shop!' }] }).success).toBe(false);
  });

  it('says what is missing: not installed, off, or wrong version', () => {
    const gateway = plugin('gateway', '1.0.0', false, [{ slug: 'shop', version: '>=2' }]);
    expect(missingRequirements(gateway, [gateway])).toContain('"shop" >=2, which is not installed');
    expect(missingRequirements(gateway, [gateway, plugin('shop', '1.5.0', true)])).toContain('but version 1.5.0 is installed');
    expect(missingRequirements(gateway, [gateway, plugin('shop', '2.1.0', false)])).toContain('SHOP, which is switched off');
    expect(missingRequirements(gateway, [gateway, plugin('shop', '2.1.0', true)])).toBeNull();
    expect(missingRequirements(plugin('plain', '1.0.0', false), [])).toBeNull();
  });

  it('keeps a required plugin on while an active plugin needs it', () => {
    const all = [plugin('shop', '1.0.0', true), plugin('gateway', '1.0.0', true, [{ slug: 'shop' }]), plugin('addon', '1.0.0', false, [{ slug: 'shop' }])];
    expect(activeDependents('shop', all)).toEqual(['GATEWAY']);
    expect(dependentsBlocking('shop', all)).toBe('GATEWAY needs this plugin. Switch it off first.');
    expect(dependentsBlocking('gateway', all)).toBeNull();
  });

  it('starts required plugins first, and survives a loop', () => {
    const order = requirementOrder([
      plugin('addon', '1.0.0', true, [{ slug: 'gateway' }]),
      plugin('gateway', '1.0.0', true, [{ slug: 'shop' }, { slug: 'not-installed' }]),
      plugin('shop', '1.0.0', true),
    ]).map((p) => p.manifest.slug);
    expect(order).toEqual(['shop', 'gateway', 'addon']);
    const loop = requirementOrder([plugin('a', '1.0.0', true, [{ slug: 'b' }]), plugin('b', '1.0.0', true, [{ slug: 'a' }])]);
    expect(loop.map((p) => p.manifest.slug).sort()).toEqual(['a', 'b']);
  });
});
