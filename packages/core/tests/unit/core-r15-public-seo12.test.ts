import { describe, it, expect } from 'vitest';
import { apiCatalogDocument, textDirection } from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round 15 public/SEO: API catalog discovery, right-to-left page direction.
describe('r15 public seo12 helpers', () => {
  it('builds an RFC 9727 linkset pointing at the API description, docs and status', () => {
    const doc = apiCatalogDocument('https://example.test/');
    expect(doc.linkset).toHaveLength(1);
    const [entry] = doc.linkset;
    expect(entry!.anchor).toBe('https://example.test/api/v1');
    expect(entry!['service-desc']).toEqual([
      { href: 'https://example.test/api/v1/openapi.json', type: 'application/vnd.oai.openapi+json;version=3.1' },
    ]);
    expect(entry!['service-doc']).toEqual([{ href: 'https://example.test/api/docs', type: 'text/html' }]);
    expect(entry!.status).toEqual([{ href: 'https://example.test/healthz', type: 'application/json' }]);
    // A site address with a path or junk never leaks into the catalog.
    expect(apiCatalogDocument('not a url').linkset[0]!.anchor).toBe('/api/v1');
  });

  it('reads the writing direction from the page language', () => {
    expect(textDirection('ar')).toBe('rtl');
    expect(textDirection('ar-EG')).toBe('rtl');
    expect(textDirection('he')).toBe('rtl');
    expect(textDirection('fa')).toBe('rtl');
    expect(textDirection('ur')).toBe('rtl');
    expect(textDirection('ps')).toBe('rtl');
    expect(textDirection('dv')).toBe('rtl');
    // An explicit script decides, even for a language usually written the other way.
    expect(textDirection('az-Arab')).toBe('rtl');
    expect(textDirection('ar-Latn')).toBe('ltr');
    expect(textDirection('en')).toBe('ltr');
    expect(textDirection('gu')).toBe('ltr');
    expect(textDirection('pt-BR')).toBe('ltr');
    expect(textDirection('')).toBe('ltr');
    expect(textDirection(null)).toBe('ltr');
    expect(textDirection('not a language!!')).toBe('ltr');
  });

  it('reserves only the exact catalog address', () => {
    expect(isReservedPath('/.well-known/api-catalog')).toBe(true);
    expect(isReservedPath('/.well-known/api-catalog/extra')).toBe(false);
    expect(isReservedPath('/.well-known/assetlinks.json')).toBe(false);
  });
});
