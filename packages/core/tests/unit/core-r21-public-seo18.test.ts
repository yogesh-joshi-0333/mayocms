import { describe, expect, it } from 'vitest';
import { cleanAuthorMeta, isLegacyEditorDiscoveryPath, uniqueFeedAuthors } from '../../src/shared/seo.js';
import { textSitemapFromXml } from '../../src/server/services/content/sitemap.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round-21 public/SEO: text sitemap, legacy editor discovery, author meta,
// feed-level authors.
describe('text sitemap', () => {
  it('lists page addresses only, unescaped, one per line', () => {
    const xml =
      '<?xml version="1.0"?><urlset><url><loc>https://x.test/</loc><lastmod>2026-01-01</lastmod>' +
      '<image:image><image:loc>https://x.test/uploads/a.png</image:loc></image:image></url>' +
      '<url><loc>https://x.test/post/a&#38;b</loc></url></urlset>';
    expect(textSitemapFromXml(xml)).toBe('https://x.test/\nhttps://x.test/post/a&b\n');
  });

  it('an empty sitemap is an empty document, junk lines never appear', () => {
    expect(textSitemapFromXml('<urlset></urlset>')).toBe('');
    expect(textSitemapFromXml('<urlset><url><loc>not a url</loc></url><url><loc>https://x.test/ok</loc></url></urlset>')).toBe('https://x.test/ok\n');
  });
});

describe('legacy editor discovery', () => {
  it('names only the editor documents Mayo does not run', () => {
    for (const p of ['/rsd.xml', '/wlwmanifest.xml', '/wp-includes/wlwmanifest.xml', '/RSD.XML']) {
      expect(isLegacyEditorDiscoveryPath(p), p).toBe(true);
      expect(isReservedPath(p), p).toBe(true);
    }
    for (const p of ['/rsd', '/rsd.xml/extra', '/wlwmanifest', '/wp-includes/other.xml', '/feed.xml']) {
      expect(isLegacyEditorDiscoveryPath(p), p).toBe(false);
    }
    expect(isReservedPath('/sitemap.txt')).toBe(true);
    expect(isReservedPath('/sitemap-2.txt')).toBe(true);
    expect(isReservedPath('/sitemap-guide.txt')).toBe(false);
  });
});

describe('author meta', () => {
  it('cleans controls and whitespace and caps the name', () => {
    expect(cleanAuthorMeta('  Bea\n\t B  ')).toBe('Bea B');
    expect(cleanAuthorMeta('')).toBeNull();
    expect(cleanAuthorMeta(null)).toBeNull();
    expect(cleanAuthorMeta(undefined)).toBeNull();
    expect(cleanAuthorMeta('x'.repeat(150))?.length).toBe(100);
  });
});

describe('feed-level authors', () => {
  it('de-duplicates by archive address, keeps first name, drops junk', () => {
    expect(
      uniqueFeedAuthors([
        { name: 'Bea B', url: 'https://x.test/author/bea' },
        { name: 'Bea Again', url: 'https://x.test/author/bea' },
        { name: '  Admin ', url: 'https://x.test/author/admin' },
        { name: '', url: 'https://x.test/author/ghost' },
        { name: 'Eve', url: 'javascript:alert(1)' },
      ])
    ).toEqual([
      { name: 'Bea B', url: 'https://x.test/author/bea' },
      { name: 'Admin', url: 'https://x.test/author/admin' },
    ]);
  });
});
