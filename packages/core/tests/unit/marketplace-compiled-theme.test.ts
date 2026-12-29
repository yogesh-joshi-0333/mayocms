import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toolchain = vi.hoisted(() => ({ canBuild: true }));
vi.mock('../../src/server/services/themes/astro-theme-builder.js', async (orig) => ({
  ...(await orig<object>()),
  canBuildThemes: async () => toolchain.canBuild,
}));

import { installOrUpdateFromMarketplace, MarketplaceItemSchema } from '../../src/server/services/marketplace/marketplace-service.js';

// HO3: a catalogue entry may carry a ready-built ZIP; a host that cannot build Astro themes downloads that one.
const registryUrl = 'http://127.0.0.1:9/catalog.json';
const sourceUrl = 'https://example.test/loom-source.zip';
const compiledUrl = 'https://example.test/loom-compiled.zip';
const hash = 'a'.repeat(64);
let base = '';
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'mayo-compiled-'));
  toolchain.canBuild = true;
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function catalog(withCompiled: boolean) {
  const downloads: string[] = [];
  const entry = {
    slug: 'loom',
    kind: 'theme',
    name: 'Loom',
    version: '1.0.0',
    downloadUrl: sourceUrl,
    ...(withCompiled ? { compiled: { downloadUrl: compiledUrl, sha256: hash } } : {}),
  };
  const fetchFn = (async (url: unknown) => {
    if (String(url) === registryUrl) return new Response(JSON.stringify({ items: [entry] }), { status: 200 });
    downloads.push(String(url));
    return new Response('nope', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchFn, downloads };
}

describe('compiled themes in the marketplace', () => {
  it('accepts an entry with or without a compiled ZIP', () => {
    const base = { slug: 'loom', kind: 'theme', name: 'Loom', version: '1.0.0', downloadUrl: sourceUrl };
    expect(MarketplaceItemSchema.safeParse(base).success).toBe(true);
    expect(MarketplaceItemSchema.parse({ ...base, compiled: { downloadUrl: compiledUrl, sha256: hash } }).compiled?.downloadUrl).toBe(compiledUrl);
    expect(MarketplaceItemSchema.safeParse({ ...base, compiled: { downloadUrl: compiledUrl, sha256: 'short' } }).success).toBe(false);
  });

  it('refuses a compiled ZIP on a plugin, and an unsigned compiled ZIP next to a signed source', () => {
    const sig = `${'A'.repeat(86)}==`;
    const theme = { slug: 'loom', kind: 'theme', name: 'Loom', version: '1.0.0', downloadUrl: sourceUrl, signature: sig, publisherKeyId: 'pub' };
    expect(MarketplaceItemSchema.safeParse({ ...theme, compiled: { downloadUrl: compiledUrl, sha256: hash } }).success).toBe(false);
    expect(MarketplaceItemSchema.safeParse({ ...theme, compiled: { downloadUrl: compiledUrl, sha256: hash, signature: sig } }).success).toBe(true);
    expect(MarketplaceItemSchema.safeParse({ ...theme, kind: 'plugin', compiled: { downloadUrl: compiledUrl, sha256: hash, signature: sig } }).success).toBe(false);
  });

  it('downloads the compiled ZIP on a host that cannot build themes', async () => {
    toolchain.canBuild = false;
    const { fetchFn, downloads } = catalog(true);
    await installOrUpdateFromMarketplace({} as never, 'loom', 'theme', base, { registryUrl, fetchFn }).catch(() => undefined);
    expect(downloads).toEqual([compiledUrl]);
  });

  it('downloads the normal ZIP on a host that can build, and for an entry with no compiled ZIP', async () => {
    for (const [canBuild, withCompiled] of [[true, true], [false, false]] as const) {
      toolchain.canBuild = canBuild;
      const { fetchFn, downloads } = catalog(withCompiled);
      await installOrUpdateFromMarketplace({} as never, 'loom', 'theme', base, { registryUrl, fetchFn }).catch(() => undefined);
      expect(downloads).toEqual([sourceUrl]);
    }
  });
});
