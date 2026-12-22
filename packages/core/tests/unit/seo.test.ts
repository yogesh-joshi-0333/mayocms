import { describe, expect, it } from 'vitest';
import { buildJsonLd, jsonLdScript, ogLocales, robotsTxt, toOgLocale } from '../../src/shared/seo.js';

describe('robots.txt', () => {
  it('keeps crawlers out of the admin, the API and setup, and names the sitemap', () => {
    const text = robotsTxt('https://example.com/');
    for (const line of ['Disallow: /admin', 'Disallow: /api/', 'Disallow: /setup', 'Disallow: /search', 'Sitemap: https://example.com/sitemap.xml']) {
      expect(text).toContain(line);
    }
    expect(text).toContain('Allow: /');
  });
});

describe('structured data', () => {
  const base = { title: 'Hello', description: 'A post', url: 'https://example.com/post/hello', siteTitle: 'Example' };

  it('describes an article with its dates, image, author and publisher', () => {
    const ld = buildJsonLd({ ...base, type: 'article', publishedAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-02-01T00:00:00Z', authorName: 'Ana', image: 'https://example.com/a.png', logoUrl: 'https://example.com/logo.png' });
    expect(ld).toMatchObject({
      '@type': 'Article',
      headline: 'Hello',
      datePublished: '2026-01-01T00:00:00Z',
      dateModified: '2026-02-01T00:00:00Z',
      image: ['https://example.com/a.png'],
      mainEntityOfPage: { '@id': 'https://example.com/post/hello' },
      author: { name: 'Ana' },
      publisher: { name: 'Example', logo: { url: 'https://example.com/logo.png' } },
    });
  });

  it('uses the publish date as the modified date when nothing else is known', () => {
    expect(buildJsonLd({ ...base, type: 'article', publishedAt: '2026-01-01T00:00:00Z' })).toMatchObject({ dateModified: '2026-01-01T00:00:00Z' });
  });

  it('describes the site with a search action', () => {
    expect(buildJsonLd({ ...base, type: 'website', url: 'https://example.com/' })).toMatchObject({
      '@type': 'WebSite',
      potentialAction: { '@type': 'SearchAction', target: 'https://example.com/search?q={search_term_string}' },
    });
  });

  it('can never end its script tag', () => {
    expect(jsonLdScript({ headline: '</script><script>alert(1)</script>' })).not.toContain('</script>');
  });
});

describe('og:locale', () => {
  it('turns page languages into Open Graph locales', () => {
    expect(toOgLocale('pt-BR')).toBe('pt_BR');
    expect(toOgLocale('en')).toBe('en');
    expect(toOgLocale('en_us')).toBe('en_US');
    expect(toOgLocale('zh-Hant-TW')).toBe('zh_TW');
  });

  it('prints nothing for missing or invalid languages', () => {
    expect(toOgLocale(undefined)).toBeNull();
    expect(toOgLocale('  ')).toBeNull();
    expect(toOgLocale('"><script>')).toBeNull();
  });

  it('lists the other translations once each, without the current one', () => {
    const result = ogLocales('en', [{ locale: 'en' }, { locale: 'fr-FR' }, { locale: 'fr_FR' }, { locale: 'x y' }, { locale: 'de' }]);
    expect(result).toEqual({ locale: 'en', alternates: ['fr_FR', 'de'] });
  });
});
