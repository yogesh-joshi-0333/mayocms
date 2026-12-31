import { describe, expect, it } from 'vitest';
import { buildJsonLd, countWords, robotsTxt } from '../../src/shared/seo.js';
import {
  discoveryIcons,
  humansTxt,
  oEmbedPathSegments,
  oEmbedXml,
  openSearchXml,
  safeHexColor,
  sitemapXsl,
  webManifest,
} from '../../src/server/services/content/discovery.js';
import { parseFeedLimit } from '../../src/server/services/content/feed.js';
import { hasPrivacySignal } from '../../src/server/services/plugins/page-view.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

describe('discovery documents', () => {
  it('builds an OpenSearch description pointing at the site search, escaped', () => {
    const xml = openSearchXml('https://example.com/', 'Ann & Bo', 'Find <things>');
    expect(xml).toContain('<ShortName>Ann &amp; Bo</ShortName>');
    expect(xml).toContain('template="https://example.com/search?q={searchTerms}"');
    expect(xml).toContain('Find &#60;things&#62;');
  });

  it('builds a manifest from settings and never prints an unchecked colour', () => {
    const manifest = webManifest('https://example.com', {
      siteTitle: 'Example',
      siteTagline: 'Notes',
      brandName: 'Example Brand',
      primaryColor: 'red; } </style><script>',
      logoUrl: '/uploads/logo.png',
      faviconUrl: '',
    });
    expect(manifest).toMatchObject({ name: 'Example Brand', start_url: '/', scope: '/', theme_color: '#2563eb' });
    expect(JSON.stringify(manifest)).not.toContain('<script>');
    expect((manifest.icons as Array<{ src: string }>).map((i) => i.src)).toContain('https://example.com/uploads/logo.png');
    expect(safeHexColor('#ABC')).toBe('#abc');
    expect(safeHexColor('blue')).toBeNull();
  });

  it('de-duplicates icons and falls back to the built-in favicon', () => {
    const icons = discoveryIcons('https://example.com', '/favicon.svg', '/favicon.svg');
    expect(icons).toHaveLength(1);
    expect(icons[0]).toMatchObject({ src: 'https://example.com/favicon.svg', type: 'image/svg+xml', sizes: 'any' });
  });

  it('writes humans.txt without personal data or a version', () => {
    const text = humansTxt('https://example.com', 'Example', 'Notes');
    expect(text).toContain('Sitemap: https://example.com/sitemap.xml');
    expect(text).not.toMatch(/@|0\.\d+\.\d+/);
  });

  it('ships a script-free sitemap stylesheet', () => {
    const xsl = sitemapXsl();
    expect(xsl).toContain('xsl:stylesheet');
    expect(xsl).not.toContain('<script');
  });

  it('reserves every discovery address against redirects and pages', () => {
    for (const path of ['/opensearch.xml', '/manifest.webmanifest', '/humans.txt', '/oembed', '/sitemap.xsl']) {
      expect(isReservedPath(path), path).toBe(true);
    }
    expect(isReservedPath('/humans')).toBe(false);
  });
});

describe('oEmbed addressing', () => {
  it('accepts same-site addresses on SITE_URL or the request host only', () => {
    expect(oEmbedPathSegments('https://example.com/post/hello', 'https://example.com', 'http://127.0.0.1:9')).toEqual(['post', 'hello']);
    expect(oEmbedPathSegments('http://127.0.0.1:9/about', 'https://example.com', 'http://127.0.0.1:9')).toEqual(['about']);
    expect(oEmbedPathSegments('https://other.example/post/hello', 'https://example.com', 'http://127.0.0.1:9')).toBeNull();
    expect(oEmbedPathSegments('javascript:alert(1)', 'https://example.com', 'https://example.com')).toBeNull();
    expect(oEmbedPathSegments('https://example.com/a/b/c/d', 'https://example.com', 'https://example.com')).toBeNull();
    expect(oEmbedPathSegments(null, 'https://example.com', 'https://example.com')).toBeNull();
  });

  it('renders the XML form with escaped fields', () => {
    const xml = oEmbedXml({ type: 'link', version: '1.0', title: 'A & B', provider_name: 'Ex', provider_url: 'https://example.com/', cache_age: 3600 });
    expect(xml).toContain('<oembed><type>link</type>');
    expect(xml).toContain('<title>A &amp; B</title>');
  });
});

describe('feed limit and privacy signal', () => {
  it('parses ?limit= strictly and caps it', () => {
    expect(parseFeedLimit(undefined)).toBeUndefined();
    expect(parseFeedLimit('5')).toBe(5);
    expect(parseFeedLimit('500')).toBe(100);
    expect(parseFeedLimit('0')).toBeNull();
    expect(parseFeedLimit('-1')).toBeNull();
    expect(parseFeedLimit('five')).toBeNull();
    expect(parseFeedLimit(['5'])).toBeNull();
  });

  it('honours DNT and Sec-GPC, nothing else', () => {
    expect(hasPrivacySignal({ dnt: '1' })).toBe(true);
    expect(hasPrivacySignal({ 'sec-gpc': '1' })).toBe(true);
    expect(hasPrivacySignal({ dnt: '0', 'sec-gpc': '0' })).toBe(false);
    expect(hasPrivacySignal({})).toBe(false);
  });
});

describe('article structured data', () => {
  it('adds language, keywords, section, word count and author address', () => {
    const ld = buildJsonLd({
      type: 'article',
      title: 'Hello',
      url: 'https://example.com/post/hello',
      siteTitle: 'Example',
      authorName: 'Ana',
      authorUrl: 'https://example.com/author/ana',
      language: 'gu-IN',
      keywords: ['mayo', 'cms'],
      section: 'News',
      wordCount: 42.9,
    });
    expect(ld).toMatchObject({
      inLanguage: 'gu-IN',
      keywords: 'mayo, cms',
      articleSection: 'News',
      wordCount: 42,
      isAccessibleForFree: true,
      author: { '@type': 'Person', name: 'Ana', url: 'https://example.com/author/ana' },
    });
  });

  it('counts words in Gujarati as well as English', () => {
    expect(countWords('Hello brave new world')).toBe(4);
    expect(countWords('કેમ છો મજામાં')).toBe(3);
    expect(countWords('')).toBe(0);
    expect(countWords(null)).toBe(0);
  });

  it('keeps crawlers out of the oEmbed endpoints', () => {
    const text = robotsTxt('https://example.com');
    expect(text).toContain('Disallow: /oembed');
    expect(text).toContain('Disallow: /wp-json/oembed/');
  });
});
