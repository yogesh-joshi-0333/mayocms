import { describe, expect, it } from 'vitest';
import {
  buildCollectionJsonLd,
  buildProfileJsonLd,
  canonicalPathRedirect,
  cleanMetaDescription,
  robotsTxt,
  twitterCardType,
} from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';
import { sitemapLastmod } from '../../src/server/services/content/sitemap.js';

// Round 9 public/SEO: canonical addresses, archive structured data, head meta quality, comments feeds.
describe('canonical address redirects', () => {
  it('strips trailing and duplicate slashes and index files, keeping the query', () => {
    expect(canonicalPathRedirect('/post/hello/', '?utm_source=x')).toBe('/post/hello?utm_source=x');
    expect(canonicalPathRedirect('//category//news//', '')).toBe('/category/news');
    expect(canonicalPathRedirect('/about/index.html', '')).toBe('/about');
    expect(canonicalPathRedirect('/index.html', '')).toBe('/');
    expect(canonicalPathRedirect('/feed.xml/', '')).toBe('/feed.xml');
  });

  it('drops a page parameter that names the first page or is junk, keeps real pages', () => {
    expect(canonicalPathRedirect('/category/news', '?page=1')).toBe('/category/news');
    expect(canonicalPathRedirect('/', '?page=0&utm_source=x')).toBe('/?utm_source=x');
    expect(canonicalPathRedirect('/category/news', '?page=abc')).toBe('/category/news');
    expect(canonicalPathRedirect('/category/news', '?page=2')).toBeNull();
    expect(canonicalPathRedirect('/post/hello', '')).toBeNull();
    expect(canonicalPathRedirect('/', '')).toBeNull();
  });

  it('never rewrites core mounts or search queries', () => {
    expect(canonicalPathRedirect('/admin/posts/', '')).toBeNull();
    expect(canonicalPathRedirect('/api/v1/content/', '')).toBeNull();
    expect(canonicalPathRedirect('/uploads/a//b.png', '')).toBeNull();
    expect(canonicalPathRedirect('/search', '?q=hello&page=1')).toBeNull();
  });
});

describe('archive structured data', () => {
  it('builds a CollectionPage with an item list of the listed posts', () => {
    const ld = buildCollectionJsonLd({
      name: 'Category: News',
      description: 'All the news',
      url: 'https://example.com/category/news',
      siteTitle: 'Example',
      items: [
        { name: 'One', url: 'https://example.com/post/one' },
        { name: 'Two', url: 'https://example.com/post/two' },
        { name: '', url: 'https://example.com/post/blank' },
        { name: 'Bad', url: 'javascript:alert(1)' },
      ],
    });
    expect(ld).toMatchObject({ '@type': 'CollectionPage', name: 'Category: News', url: 'https://example.com/category/news' });
    const list = (ld as { mainEntity: { itemListElement: unknown[] } }).mainEntity;
    expect(list.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'One', url: 'https://example.com/post/one' },
      { '@type': 'ListItem', position: 2, name: 'Two', url: 'https://example.com/post/two' },
    ]);
  });

  it('builds a ProfilePage for an author without any private field', () => {
    const ld = buildProfileJsonLd({
      name: 'Ana',
      username: 'ana',
      url: 'https://example.com/author/ana',
      siteTitle: 'Example',
      image: 'https://example.com/ana.png',
    });
    expect(ld).toMatchObject({
      '@type': 'ProfilePage',
      mainEntity: { '@type': 'Person', name: 'Ana', alternateName: 'ana', url: 'https://example.com/author/ana', image: 'https://example.com/ana.png' },
    });
    expect(JSON.stringify(ld)).not.toContain('@example.com');
  });
});

describe('head meta quality', () => {
  it('cleans a description: tags and entities out, whitespace folded, word-boundary cut', () => {
    expect(cleanMetaDescription('<p>Hello &amp;   welcome</p>\n to   Mayo</p>')).toBe('Hello & welcome to Mayo');
    const long = cleanMetaDescription('word '.repeat(80));
    expect(long.length).toBeLessThanOrEqual(161);
    expect(long.endsWith('…')).toBe(true);
    expect(cleanMetaDescription('')).toBe('');
    expect(cleanMetaDescription(null)).toBe('');
    // Gujarati text survives whole words.
    expect(cleanMetaDescription('નમસ્તે દુનિયા, આ માયો છે')).toBe('નમસ્તે દુનિયા, આ માયો છે');
  });

  it('asks for a large twitter card only when there is a picture', () => {
    expect(twitterCardType('https://example.com/a.png')).toBe('summary_large_image');
    expect(twitterCardType(null)).toBe('summary');
    expect(twitterCardType('')).toBe('summary');
  });
});

describe('comments feeds and sitemap dates', () => {
  it('reserves the comments feed addresses for core', () => {
    expect(isReservedPath('/comments/feed.xml')).toBe(true);
    expect(isReservedPath('/post/hello/comments/feed.atom')).toBe(true);
    expect(isReservedPath('/hello/comments/feed.json')).toBe(true);
    expect(isReservedPath('/comments')).toBe(false);
    expect(isReservedPath('/post/hello/comments')).toBe(false);
  });

  it('normalises sitemap lastmod values to ISO, dropping junk', () => {
    expect(sitemapLastmod('2026-01-02 03:04:05')).toBe('2026-01-02T03:04:05.000Z');
    expect(sitemapLastmod('2026-01-02T03:04:05.000Z')).toBe('2026-01-02T03:04:05.000Z');
    expect(sitemapLastmod('not a date')).toBeNull();
    expect(sitemapLastmod(null)).toBeNull();
  });

  it('keeps crawlers out of the internal parts address', () => {
    expect(robotsTxt('https://example.com')).toContain('Disallow: /__mayo/');
  });
});
