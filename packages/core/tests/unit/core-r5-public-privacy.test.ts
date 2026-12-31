import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { buildJsonLd } from '../../src/shared/seo.js';
import { consentForRequest, hasGpcSignal } from '../../src/server/services/plugins/consent.js';
import { sitemapImageXml } from '../../src/server/services/content/sitemap.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

describe('R5 public/SEO/privacy unit', () => {
  it('article JSON-LD carries image size, language, keywords and author address', () => {
    const ld = buildJsonLd({
      type: 'article', title: 'Hello', url: 'https://example.com/post/hello', siteTitle: 'Site',
      image: 'https://example.com/uploads/a.webp', imageWidth: 1200, imageHeight: 630, imageAlt: 'A picture',
      language: 'gu-IN', keywords: ['Mayo', 'CMS', ''], authorName: 'Ann', authorUrl: 'https://example.com/author/ann',
    }) as Record<string, any>;
    expect(ld.image).toEqual([{ '@type': 'ImageObject', url: 'https://example.com/uploads/a.webp', width: 1200, height: 630, caption: 'A picture' }]);
    expect(ld.inLanguage).toBe('gu-IN');
    expect(ld.keywords).toBe('Mayo, CMS');
    expect(ld.author).toEqual({ '@type': 'Person', name: 'Ann', url: 'https://example.com/author/ann' });
    // Bad sizes/language never print.
    const bad = buildJsonLd({ type: 'article', title: 'x', url: 'https://e.com/', siteTitle: 's', image: 'https://e.com/a.png', imageWidth: -1, language: 'not a lang!' }) as Record<string, any>;
    expect(bad.image).toEqual(['https://e.com/a.png']);
    expect(bad.inLanguage).toBeUndefined();
  });

  it('GPC signal counts as declined only without an explicit cookie choice', () => {
    expect(hasGpcSignal('1')).toBe(true);
    expect(hasGpcSignal('0')).toBe(false);
    expect(hasGpcSignal(undefined)).toBe(false);
    expect(consentForRequest(undefined, '1')).toBe('declined');
    expect(consentForRequest('mayo_consent=accepted', '1')).toBe('accepted');
    expect(consentForRequest('mayo_consent=declined', undefined)).toBe('declined');
    expect(consentForRequest(undefined, undefined)).toBeNull();
  });

  it('sitemap image entry carries the alt text as image title, escaped', () => {
    expect(sitemapImageXml('https://e.com', 'a b.webp', 'Cats & <dogs>')).toBe(
      '<image:image><image:loc>https://e.com/uploads/a%20b.webp</image:loc><image:title>Cats &amp; &#60;dogs&#62;</image:title></image:image>'
    );
    expect(sitemapImageXml('https://e.com', 'a.webp', '')).not.toContain('image:title');
  });

  it('gpc.json and per-type feeds are reserved core addresses', () => {
    expect(isReservedPath('/.well-known/gpc.json')).toBe(true);
    expect(isReservedPath('/page/feed.xml')).toBe(true);
    expect(isReservedPath('/recipes/feed.json')).toBe(true);
    expect(isReservedPath('/recipes/feed-guide')).toBe(false);
  });

  it('newsletter CSV cells cannot start a spreadsheet formula', () => {
    const require = createRequire(import.meta.url);
    const plugin = require('../../../../free-plugins/mayo-newsletter/index.cjs') as { csvCell: (v: unknown) => string };
    expect(plugin.csvCell('=2+5')).toBe('"\'=2+5"');
    expect(plugin.csvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');
    expect(plugin.csvCell('a"b')).toBe('"a""b"');
    expect(plugin.csvCell('ann@example.com')).toBe('"ann@example.com"');
  });
});
