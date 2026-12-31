import { describe, expect, it } from 'vitest';
import { buildBreadcrumbJsonLd, buildJsonLd, jsonLdScript, ogLocales, pagedLinks, parseBlockedAiCrawlers, robotsTxt, toOgLocale, withXDefault } from '../../src/shared/seo.js';

describe('robots.txt', () => {
  it('keeps crawlers out of the admin, the API and setup, and names the sitemap', () => {
    const text = robotsTxt('https://example.com/');
    for (const line of ['Disallow: /admin', 'Disallow: /api/', 'Disallow: /setup', 'Disallow: /search', 'Sitemap: https://example.com/sitemap.xml']) {
      expect(text).toContain(line);
    }
    expect(text).toContain('Allow: /');
  });

  it('turns AI crawlers away only when the owner switched them off (task 128)', () => {
    expect(robotsTxt('https://example.com')).not.toContain('GPTBot');
    const off = robotsTxt('https://example.com', true, false);
    for (const bot of ['GPTBot', 'ClaudeBot', 'CCBot', 'Google-Extended', 'PerplexityBot']) {
      expect(off).toContain(`User-agent: ${bot}\nDisallow: /`);
    }
    expect(off).toContain('Sitemap: https://example.com/sitemap.xml');
    // Indexing off still disallows everything, AI switch or not.
    expect(robotsTxt('https://example.com', false, true)).toBe(
      'User-agent: *\nContent-Signal: search=no, ai-input=no, ai-train=no\nDisallow: /\n'
    );
  });

  it('blocks AI crawlers one by one; unknown names are dropped (128)', () => {
    const text = robotsTxt('https://example.com', true, true, ['GPTBot', 'NotABot']);
    expect(text).toContain('User-agent: GPTBot\nDisallow: /');
    expect(text).not.toContain('ClaudeBot');
    expect(text).not.toContain('NotABot');
    expect(parseBlockedAiCrawlers('ClaudeBot, GPTBot, ClaudeBot, junk')).toEqual(['GPTBot', 'ClaudeBot']);
    expect(parseBlockedAiCrawlers(undefined)).toEqual([]);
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
      potentialAction: {
        '@type': 'SearchAction',
        target: { '@type': 'EntryPoint', urlTemplate: 'https://example.com/search?q={search_term_string}' },
      },
    });
  });

  it('gives the website the same address on every page', () => {
    expect(buildJsonLd({ ...base, type: 'website', url: 'https://example.com/about' })).toMatchObject({ url: 'https://example.com/' });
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

describe('breadcrumbs', () => {
  it('lists the trail as a BreadcrumbList with positions', () => {
    const ld = buildBreadcrumbJsonLd([
      { name: 'Home', url: 'https://example.com/' },
      { name: 'News', url: 'https://example.com/category/news' },
      { name: 'Hello', url: 'https://example.com/hello' },
    ]);
    expect(ld).toEqual({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://example.com/' },
        { '@type': 'ListItem', position: 2, name: 'News', item: 'https://example.com/category/news' },
        { '@type': 'ListItem', position: 3, name: 'Hello', item: 'https://example.com/hello' },
      ],
    });
  });

  it('drops items without a name or a web address, and needs two items', () => {
    const ld = buildBreadcrumbJsonLd([
      { name: 'Home', url: 'https://example.com/' },
      { name: ' ', url: 'https://example.com/x' },
      { name: 'Bad', url: 'javascript:alert(1)' },
      { name: 'Post', url: 'https://example.com/post' },
    ]);
    expect((ld?.itemListElement as unknown[]).length).toBe(2);
    expect(buildBreadcrumbJsonLd([{ name: 'Home', url: 'https://example.com/' }])).toBeNull();
    expect(buildBreadcrumbJsonLd([])).toBeNull();
  });
});

describe('previous and next page links', () => {
  it('has only next on page 1 and only prev on the last page', () => {
    expect(pagedLinks('https://example.com/category/news', 1, true)).toEqual({ prev: null, next: 'https://example.com/category/news?page=2' });
    expect(pagedLinks('https://example.com/category/news?page=3', 3, false)).toEqual({ prev: 'https://example.com/category/news?page=2', next: null });
  });

  it('points page 2 back to the address without ?page and keeps other parameters', () => {
    expect(pagedLinks('https://example.com/?page=2&lang=x#top', 2, true)).toEqual({ prev: 'https://example.com/?lang=x', next: 'https://example.com/?page=3&lang=x' });
  });

  it('gives nothing for a single page or a bad address', () => {
    expect(pagedLinks('https://example.com/', 1, false)).toEqual({ prev: null, next: null });
    expect(pagedLinks('not a url', 2, true)).toEqual({ prev: null, next: null });
    expect(pagedLinks('https://example.com/', undefined, undefined)).toEqual({ prev: null, next: null });
  });
});

describe('x-default hreflang', () => {
  const alts = [
    { locale: 'en', href: 'https://example.com/hello' },
    { locale: 'fr', href: 'https://example.com/fr/bonjour' },
  ];

  it('adds x-default for the default-language translation', () => {
    expect(withXDefault(alts, 'en')).toEqual([...alts, { locale: 'x-default', href: 'https://example.com/hello' }]);
  });

  it('adds nothing without a default-language translation, for one page, or twice', () => {
    expect(withXDefault(alts, 'de')).toEqual(alts);
    expect(withXDefault(alts.slice(0, 1), 'en')).toEqual(alts.slice(0, 1));
    const once = withXDefault(alts, 'en');
    expect(withXDefault(once, 'en')).toEqual(once);
  });

  it('is not an og:locale alternate', () => {
    expect(ogLocales('en', withXDefault(alts, 'en'))).toEqual({ locale: 'en', alternates: ['fr'] });
  });
});
