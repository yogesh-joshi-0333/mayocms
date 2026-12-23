import { describe, it, expect } from 'vitest';
import { buildPublicCacheKey } from '../../src/server/app.js';

describe('B7: public page cache key', () => {
  it('keys on path plus allowlisted params in a stable order', () => {
    expect(buildPublicCacheKey('/blog', {})).toBe('/blog');
    expect(buildPublicCacheKey('/blog', { page: '2' })).toBe('/blog?page=2');
    // Every search word would be a new entry, and made-up words could push out all real pages.
    expect(buildPublicCacheKey('/search', { q: 'mayo', page: '2' })).toBeNull();
  });

  it('refuses to cache unknown query params (cache-busting / eviction attack)', () => {
    expect(buildPublicCacheKey('/', { x: '1' })).toBeNull();
    expect(buildPublicCacheKey('/', { utm_source: 'mail' })).toBeNull();
  });
});
