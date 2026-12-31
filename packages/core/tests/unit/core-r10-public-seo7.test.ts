import { describe, expect, it } from 'vitest';
import { absolutizeHtmlUrls, dateArchiveOf, feedAliasTarget, searchPageLinks } from '../../src/shared/seo.js';

describe('date archives', () => {
  it('parses year, month and day addresses with a half-open range and label', () => {
    expect(dateArchiveOf(['2026'])).toMatchObject({ year: 2026, path: '/2026', from: '2026-01-01', to: '2027-01-01' });
    expect(dateArchiveOf(['2026', '12'])).toMatchObject({ year: 2026, month: 12, path: '/2026/12', from: '2026-12-01', to: '2027-01-01' });
    const day = dateArchiveOf(['2026', '02', '28']);
    expect(day).toMatchObject({ year: 2026, month: 2, day: 28, path: '/2026/02/28', from: '2026-02-28', to: '2026-03-01' });
    expect(day!.label).toContain('2026');
    expect(dateArchiveOf(['2026', '12'])!.label).toContain('December');
  });

  it('rejects impossible or non-date addresses', () => {
    for (const seg of [['2026', '13'], ['2026', '02', '30'], ['2026', '00'], ['99'], ['abcd'], ['2026', '1'], ['2026', '12', '01', 'x'], []]) {
      expect(dateArchiveOf(seg)).toBeNull();
    }
  });
});

describe('feed content addresses', () => {
  it('makes same-site links and pictures absolute, leaves others alone', () => {
    const html = '<p><a href="/post/hello">x</a><img src="/uploads/a.png"><a href="https://other.test/y">y</a><a href="#frag">f</a><a href="mailto:a@b.test">m</a></p>';
    const out = absolutizeHtmlUrls(html, 'https://example.com/');
    expect(out).toContain('href="https://example.com/post/hello"');
    expect(out).toContain('src="https://example.com/uploads/a.png"');
    expect(out).toContain('href="https://other.test/y"');
    expect(out).toContain('href="#frag"');
    expect(out).toContain('href="mailto:a@b.test"');
    expect(absolutizeHtmlUrls('<a href="//evil.test/x">x</a>', 'https://example.com')).not.toContain('example.com//evil');
  });
});

describe('WordPress-shaped aliases', () => {
  it('maps ?feed= and ?s= to the canonical addresses only on the home page', () => {
    expect(feedAliasTarget('/', '?feed=rss2')).toBe('/feed.xml');
    expect(feedAliasTarget('/', '?feed=atom')).toBe('/feed.atom');
    expect(feedAliasTarget('/', '?feed=json')).toBe('/feed.json');
    expect(feedAliasTarget('/feed', '')).toBe('/feed.xml');
    expect(feedAliasTarget('/feed/', '')).toBe('/feed.xml');
    expect(feedAliasTarget('/', '?s=hello%20world')).toBe('/search?q=hello+world');
    expect(feedAliasTarget('/post/hello', '?s=x')).toBeNull();
    expect(feedAliasTarget('/', '?feed=junk')).toBeNull();
    expect(feedAliasTarget('/', '')).toBeNull();
  });
});

describe('search paging links', () => {
  it('keeps the query in prev/next and drops page 1', () => {
    expect(searchPageLinks('https://example.com', 'hello world', 1, true)).toEqual({
      prev: null,
      next: 'https://example.com/search?q=hello+world&page=2',
    });
    expect(searchPageLinks('https://example.com/', 'x', 3, false)).toEqual({
      prev: 'https://example.com/search?q=x&page=2',
      next: null,
    });
  });
});
