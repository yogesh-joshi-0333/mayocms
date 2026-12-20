import { describe, expect, it } from 'vitest';
import AdmZip from 'adm-zip';
import { assertPackageMatchesCatalog, MarketplaceError } from '../../src/server/services/marketplace/marketplace-service.js';

// Security follow-up F16 (first part): a signed package must be the one the catalogue entry names. The signature only
// covers the file's bytes, so without this a signed older version (or another signed package) could be installed
// under a newer catalogue entry.
const zip = (files: Record<string, string>) => {
  const z = new AdmZip();
  for (const [name, text] of Object.entries(files)) z.addFile(name, Buffer.from(text));
  return z.toBuffer();
};
const item = { slug: 'mayo-seo', version: '1.2.0' };
const code = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return e instanceof MarketplaceError ? e.code : `other:${String(e)}`;
  }
  return 'ok';
};

describe('package matches its catalogue entry', () => {
  it('accepts a plugin whose manifest has the same slug and version', () => {
    expect(code(() => assertPackageMatchesCatalog(zip({ 'plugin.json': JSON.stringify({ slug: 'mayo-seo', version: '1.2.0' }) }), item, 'plugin'))).toBe('ok');
  });

  it('accepts a theme, and a manifest inside one top-level folder', () => {
    expect(code(() => assertPackageMatchesCatalog(zip({ 'mayo-seo/theme.json': JSON.stringify({ slug: 'mayo-seo', version: '1.2.0' }) }), item, 'theme'))).toBe('ok');
  });

  it('refuses another package signed by the same publisher', () => {
    expect(code(() => assertPackageMatchesCatalog(zip({ 'plugin.json': JSON.stringify({ slug: 'other-plugin', version: '1.2.0' }) }), item, 'plugin'))).toBe('PACKAGE_MISMATCH');
  });

  it('refuses an older (or any different) version under a newer catalogue entry', () => {
    expect(code(() => assertPackageMatchesCatalog(zip({ 'plugin.json': JSON.stringify({ slug: 'mayo-seo', version: '1.0.0' }) }), item, 'plugin'))).toBe('PACKAGE_MISMATCH');
  });

  it('leaves a package without a readable manifest to the installer, which reports it', () => {
    expect(code(() => assertPackageMatchesCatalog(zip({ 'readme.txt': 'hi' }), item, 'plugin'))).toBe('ok');
    expect(code(() => assertPackageMatchesCatalog(zip({ 'plugin.json': '{not json' }), item, 'plugin'))).toBe('ok');
  });
});
