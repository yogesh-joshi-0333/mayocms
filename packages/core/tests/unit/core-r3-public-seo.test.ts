import { describe, it, expect } from 'vitest';
import { feedSummary } from '../../src/server/services/content/search-service.js';
import { withPreservedQuery } from '../../src/server/services/content/redirect-service.js';
import { slugWords, suggestionScore } from '../../src/server/services/content/not-found-suggestions.js';

// Round 3 public/SEO/privacy: pure helpers behind feeds, redirects and 404 suggestions.
describe('feed summary, redirect query, suggestion scoring', () => {
  it('feed summary prefers the excerpt, else the start of the post text', () => {
    const blocks = JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: 'Hello wide world of feeds' }] }]);
    expect(feedSummary(' Own excerpt ', blocks)).toBe('Own excerpt');
    expect(feedSummary(null, blocks)).toBe('Hello wide world of feeds');
    expect(feedSummary('', 'not json')).toBe('');
    // A bold word keeps its comma, a word half in bold stays one word, and two blocks never run together.
    const p = (...parts: string[]) => ({ type: 'paragraph', content: parts.map((text) => ({ type: 'text', text })) });
    const marked = JSON.stringify([p('Fresh ', 'plants', ', every day'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('un', 'potted')] }, { type: 'listItem', content: [p('potted')] }] }]);
    expect(feedSummary(null, marked)).toBe('Fresh plants, every day unpotted potted');
    const long = JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: 'word '.repeat(100) }] }]);
    const cut = feedSummary(null, long, 50);
    expect(cut.length).toBeLessThanOrEqual(51);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('redirect keeps the visitor query only when the target has none', () => {
    expect(withPreservedQuery('/new-page', 'utm_source=news', 301)).toBe('/new-page?utm_source=news');
    expect(withPreservedQuery('https://example.com/x#part', 'a=1', 302)).toBe('https://example.com/x?a=1#part');
    expect(withPreservedQuery('/new-page?fixed=1', 'utm_source=news', 301)).toBe('/new-page?fixed=1');
    expect(withPreservedQuery('/gone', 'a=1', 410)).toBe('/gone');
    expect(withPreservedQuery('/new-page', '', 301)).toBe('/new-page');
    expect(withPreservedQuery('/new-page', 'a=1 b=2', 301)).toBe('/new-page');
    expect(withPreservedQuery('/new-page', 'x'.repeat(1001), 301)).toBe('/new-page');
  });

  it('suggestion words and scoring', () => {
    expect(slugWords('/post/Hello-World-2026/')).toEqual(['post', 'hello', 'world']);
    expect(suggestionScore(['hello', 'world'], 'hello-world')).toBe(4);
    expect(suggestionScore(['gardening'], 'garden-tools')).toBe(1);
    expect(suggestionScore(['cooking'], 'hello-world')).toBe(0);
  });
});
