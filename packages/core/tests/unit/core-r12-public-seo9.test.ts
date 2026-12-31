import { describe, expect, it } from 'vitest';
import { AI_CRAWLERS, feedLinkHeader, pagedPathRedirect, readingTimeMinutes, robotsTxt } from '../../src/shared/seo.js';

// Round 12 public/SEO: WordPress-shaped pretty pagination addresses, feed
// autodiscovery Link header, current AI crawler tokens, reading time.
describe('pagedPathRedirect', () => {
  it('maps pretty pagination to the canonical ?page= address', () => {
    expect(pagedPathRedirect('/page/2')).toBe('/?page=2');
    expect(pagedPathRedirect('/page/1')).toBe('/');
    expect(pagedPathRedirect('/page/2/')).toBe('/?page=2');
    expect(pagedPathRedirect('/category/news/page/3')).toBe('/category/news?page=3');
    expect(pagedPathRedirect('/tag/fresh/page/2')).toBe('/tag/fresh?page=2');
    expect(pagedPathRedirect('/author/bea/page/4')).toBe('/author/bea?page=4');
    expect(pagedPathRedirect('/books/page/2')).toBe('/books?page=2');
    expect(pagedPathRedirect('/category/news/page/1')).toBe('/category/news');
  });

  it('keeps other query parameters and replaces an existing page parameter', () => {
    expect(pagedPathRedirect('/page/2', '?utm_source=x&page=9')).toBe('/?utm_source=x&page=2');
    expect(pagedPathRedirect('/page/1', '?utm_source=x')).toBe('/?utm_source=x');
  });

  it('refuses junk, out-of-range and non-pagination addresses', () => {
    expect(pagedPathRedirect('/page/0')).toBeNull();
    expect(pagedPathRedirect('/page/10001')).toBeNull();
    expect(pagedPathRedirect('/page/two')).toBeNull();
    expect(pagedPathRedirect('/page/2/extra')).toBeNull();
    expect(pagedPathRedirect('/post/hello')).toBeNull();
    expect(pagedPathRedirect('/category/news')).toBeNull();
    expect(pagedPathRedirect('/admin/page/2')).toBeNull();
    expect(pagedPathRedirect('/api/page/2')).toBeNull();
    expect(pagedPathRedirect('//page/2')).toBeNull();
    expect(pagedPathRedirect('/category//page/2')).toBeNull();
  });
});

describe('feedLinkHeader', () => {
  it('offers the site feeds on ordinary pages', () => {
    const header = feedLinkHeader('/post/hello');
    expect(header).toContain('</feed.xml>; rel="alternate"; type="application/rss+xml"');
    expect(header).toContain('</feed.atom>; rel="alternate"; type="application/atom+xml"');
    expect(header).toContain('</feed.json>; rel="alternate"; type="application/feed+json"');
  });

  it('puts the archive feed first on category, tag and author archives', () => {
    expect(feedLinkHeader('/category/news').startsWith('</category/news/feed.xml>')).toBe(true);
    expect(feedLinkHeader('/tag/fresh/').startsWith('</tag/fresh/feed.xml>')).toBe(true);
    expect(feedLinkHeader('/author/bea').startsWith('</author/bea/feed.xml>')).toBe(true);
    // A slug with characters that would break the header is encoded, never raw.
    expect(feedLinkHeader('/category/a b')).not.toContain('a b');
  });
});

describe('AI crawlers in robots.txt', () => {
  it('names the current documented AI crawler tokens when the owner turns them away', () => {
    for (const bot of [
      'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot',
      'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot-Extended', 'Amazonbot',
      'meta-externalagent', 'meta-externalfetcher', 'FacebookBot', 'Bytespider', 'CCBot',
      'cohere-ai', 'Diffbot', 'ImagesiftBot', 'Omgilibot', 'Timpibot', 'YouBot', 'AI2Bot',
      'DuckAssistBot', 'MistralAI-User', 'PanguBot', 'Webzio-Extended', 'anthropic-ai',
    ]) {
      expect(AI_CRAWLERS).toContain(bot);
    }
    expect(new Set(AI_CRAWLERS).size).toBe(AI_CRAWLERS.length);
    const off = robotsTxt('https://example.com', true, false);
    expect(off).toContain('User-agent: Applebot-Extended\nDisallow: /');
    expect(robotsTxt('https://example.com')).not.toContain('Applebot-Extended');
  });
});

describe('readingTimeMinutes', () => {
  it('counts words at 200 a minute, at least one minute for real text', () => {
    expect(readingTimeMinutes('')).toBe(0);
    expect(readingTimeMinutes('   ')).toBe(0);
    expect(readingTimeMinutes('hello world')).toBe(1);
    expect(readingTimeMinutes(Array(200).fill('word').join(' '))).toBe(1);
    expect(readingTimeMinutes(Array(201).fill('word').join(' '))).toBe(2);
    expect(readingTimeMinutes(Array(1000).fill('word').join(' '))).toBe(5);
  });

  it('strips markup and counts Gujarati words whole', () => {
    expect(readingTimeMinutes('<p>Hello <strong>world</strong></p>')).toBe(1);
    const gujarati = Array(400).fill('નમસ્તે').join(' ');
    expect(readingTimeMinutes(gujarati)).toBe(2);
    expect(readingTimeMinutes(null)).toBe(0);
    expect(readingTimeMinutes(undefined)).toBe(0);
  });
});
