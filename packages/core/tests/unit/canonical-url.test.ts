import { describe, expect, it } from 'vitest';
import { canonicalUrl } from '../../src/server/services/content/canonical-url.js';

describe('canonicalUrl', () => {
  it('uses the configured site address, not the request', () => {
    expect(canonicalUrl('https://example.com/', '/blog/hello')).toBe('https://example.com/blog/hello');
    expect(canonicalUrl('https://example.com', '/')).toBe('https://example.com/');
  });

  it('drops tracking and filter parameters but keeps the page number past 1', () => {
    expect(canonicalUrl('https://example.com', '/blog', '?utm_source=x&q=1')).toBe('https://example.com/blog');
    expect(canonicalUrl('https://example.com', '/blog', '?page=3&utm=x')).toBe('https://example.com/blog?page=3');
    expect(canonicalUrl('https://example.com', '/blog', '?page=1')).toBe('https://example.com/blog');
    expect(canonicalUrl('https://example.com', '/blog', '?page=abc')).toBe('https://example.com/blog');
  });

  it('copes with a path without a leading slash', () => {
    expect(canonicalUrl('https://example.com', 'about')).toBe('https://example.com/about');
  });
});
