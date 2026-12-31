import { describe, it, expect } from 'vitest';
import { parseFeedPage, feedPageUrls, tdmRepDocument, FEED_PAGE_SIZE, FEED_MAX_PAGE } from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round 13 public/SEO: feed paging, TDM reservation document, gzipped sitemaps.
describe('feed paging parameters', () => {
  it('defaults to page 1 and accepts plain page numbers', () => {
    expect(parseFeedPage(undefined)).toBe(1);
    expect(parseFeedPage('1')).toBe(1);
    expect(parseFeedPage('2')).toBe(2);
    expect(parseFeedPage(String(FEED_MAX_PAGE))).toBe(FEED_MAX_PAGE);
  });
  it('refuses junk, zero, negatives, fractions and out-of-range pages', () => {
    for (const bad of ['0', '-1', '1.5', 'abc', '', ' 2', '2 ', '02', '+2', '2e3', String(FEED_MAX_PAGE + 1), ['2', '3'], 2, null]) {
      expect(parseFeedPage(bad as never)).toBeNull();
    }
  });
  it('page size is the long-standing feed size', () => {
    expect(FEED_PAGE_SIZE).toBe(20);
  });
});

describe('feed page addresses', () => {
  it('page 1 is the bare feed, later pages carry ?page=', () => {
    expect(feedPageUrls('https://example.test', '/feed.xml', 1, true)).toEqual({
      self: 'https://example.test/feed.xml',
      prev: null,
      next: 'https://example.test/feed.xml?page=2',
    });
    expect(feedPageUrls('https://example.test/', '/category/news/feed.atom', 3, true)).toEqual({
      self: 'https://example.test/category/news/feed.atom?page=3',
      prev: 'https://example.test/category/news/feed.atom?page=2',
      next: 'https://example.test/category/news/feed.atom?page=4',
    });
    // Back to page 1 drops the parameter (one canonical first page).
    expect(feedPageUrls('https://example.test', '/feed.json', 2, false)).toEqual({
      self: 'https://example.test/feed.json?page=2',
      prev: 'https://example.test/feed.json',
      next: null,
    });
  });
});

describe('TDM reservation document', () => {
  it('reserves text-and-data-mining rights when AI crawlers are turned away', () => {
    expect(tdmRepDocument(true, false)).toEqual([{ location: '/', 'tdm-reservation': 1 }]);
  });
  it('reserves them while indexing is off, whatever the AI switch says', () => {
    expect(tdmRepDocument(false, true)).toEqual([{ location: '/', 'tdm-reservation': 1 }]);
    expect(tdmRepDocument(false, false)).toEqual([{ location: '/', 'tdm-reservation': 1 }]);
  });
  it('states no reservation when indexing and AI crawlers are both allowed', () => {
    expect(tdmRepDocument(true, true)).toEqual([{ location: '/', 'tdm-reservation': 0 }]);
  });
});

describe('core-owned addresses', () => {
  it('reserves the TDM document and gzipped sitemaps, not look-alikes', () => {
    expect(isReservedPath('/.well-known/tdmrep.json')).toBe(true);
    expect(isReservedPath('/sitemap.xml.gz')).toBe(true);
    expect(isReservedPath('/sitemap-2.xml.gz')).toBe(true);
    expect(isReservedPath('/sitemap-guide.xml.gz')).toBe(true); // paged-sitemap shape, like /sitemap-guide.xml
    expect(isReservedPath('/sitemap.xml.gz/extra')).toBe(false);
    expect(isReservedPath('/my-sitemap.xml.gz')).toBe(false);
    expect(isReservedPath('/.well-known/tdmrep.json.bak')).toBe(false);
  });
});
