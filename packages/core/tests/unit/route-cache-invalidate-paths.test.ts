import { describe, expect, it, vi } from 'vitest';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';
import type { SharedState } from '../../src/server/services/shared/shared-state.js';

const page = { html: '<p>x</p>', statusCode: 200, contentType: 'text/html' };

function seeded(keys: string[], maxEntries = 500): RouteCache {
  const cache = new RouteCache(maxEntries, 60_000, () => null);
  for (const key of keys) cache.set(key, page);
  return cache;
}

describe('page cache: selective invalidation (task 218 step 1)', () => {
  it('drops the page, its ?page= copies, its consent copies and its trailing-slash copy', () => {
    const cache = seeded([
      '/post/hello',
      '/post/hello/',
      '/post/hello?page=2',
      '/post/hello#consent=accepted',
      '/post/hello?page=3#consent=rejected',
      '/post/other',
      '/blog?page=2',
    ]);
    expect(cache.invalidatePaths(['/post/hello'])).toBe(5);
    expect(cache.get('/post/hello')).toBeNull();
    expect(cache.get('/post/other')).not.toBeNull();
    expect(cache.get('/blog?page=2')).not.toBeNull();
    expect(cache.size()).toBe(2);
  });

  it('normalises the paths it is given (trailing slash, missing slash, suffixes, duplicates)', () => {
    const cache = seeded(['/about', '/contact']);
    expect(cache.invalidatePaths(['/about/', '/about', 'about?page=1'])).toBe(1);
    expect(cache.get('/contact')).not.toBeNull();
  });

  it('drops one locale-prefixed copy, but not a deeper path or a second prefix', () => {
    const cache = seeded([
      '/post/hello',
      '/gu/post/hello',
      '/en-GB/post/hello?page=2#consent=accepted',
      '/gu/hi/post/hello',
      '/post/hello/world',
      '/news/post/hello',
    ]);
    // /news/... is no locale prefix, so that copy is a different page and stays.
    expect(cache.invalidatePaths(['/post/hello'])).toBe(3);
    expect(cache.get('/gu/hi/post/hello')).not.toBeNull();
    expect(cache.get('/post/hello/world')).not.toBeNull();
    expect(cache.get('/news/post/hello')).not.toBeNull();
  });

  it('drops the localised home page with the home page', () => {
    const cache = seeded(['/', '/gu', '/gu/', '/gu/about']);
    expect(cache.invalidatePaths(['/'])).toBe(3);
    expect(cache.get('/gu/about')).not.toBeNull();
  });

  it('matches a decoded path against the percent-encoded cached key', () => {
    const cache = seeded(['/caf%C3%A9', '/coffee']);
    expect(cache.invalidatePaths(['/café'])).toBe(1);
    expect(cache.get('/coffee')).not.toBeNull();
  });

  it('drops literal xml: keys exactly and xml: prefix keys by prefix', () => {
    const cache = seeded(['xml:feed', 'xml:feed2', 'xml:sitemap:', 'xml:sitemap:1', 'xml:sitemap:2', '/']);
    expect(cache.invalidatePaths(['xml:feed'])).toBe(1);
    expect(cache.get('xml:feed2')).not.toBeNull();
    expect(cache.invalidatePaths(['xml:sitemap:'])).toBe(3);
    expect(cache.size()).toBe(2);
    expect(cache.get('/')).not.toBeNull();
  });

  it('a page path never drops xml: keys, and an xml: key never drops pages', () => {
    const cache = seeded(['xml:feed', '/feed.xml']);
    expect(cache.invalidatePaths(['/feed.xml'])).toBe(1);
    expect(cache.get('xml:feed')).not.toBeNull();
  });

  it('keeps a copy keyed by an unknown query parameter (the page cache never stores one)', () => {
    const cache = seeded(['/post/hello?x=1', '/post/hello']);
    expect(cache.invalidatePaths(['/post/hello'])).toBe(1);
    expect(cache.get('/post/hello?x=1')).not.toBeNull();
  });

  it('bumps the shared version like invalidateAll, even when nothing was held here', () => {
    const bumpVersion = vi.fn(async () => undefined);
    const shared = { bumpVersion } as unknown as SharedState;
    const cache = new RouteCache(10, 60_000, () => shared);
    cache.set('/a', page);
    expect(cache.invalidatePaths(['/not-held'])).toBe(0);
    expect(bumpVersion).toHaveBeenCalledTimes(1);
    expect(bumpVersion).toHaveBeenCalledWith('route-cache');
    expect(cache.get('/a')).not.toBeNull();

    // No paths: the caller decided nothing changed, so other servers are not disturbed.
    expect(cache.invalidatePaths([])).toBe(0);
    expect(cache.invalidatePaths(['', '  '])).toBe(0);
    expect(bumpVersion).toHaveBeenCalledTimes(1);
  });

  it('invalidateAll returns how many entries it dropped', () => {
    const cache = seeded(['/a', '/b', 'xml:feed']);
    expect(cache.invalidateAll()).toBe(3);
    expect(cache.invalidateAll()).toBe(0);
    expect(cache.size()).toBe(0);
  });

  it('measured: one comment drops a few copies and keeps the rest of a full cache warm', () => {
    // A full 200-entry cache (the default size): 194 unrelated pages plus the copies of
    // the commented post a busy site would hold.
    const cache = new RouteCache(200, 60_000, () => null);
    for (let i = 0; i < 194; i++) cache.set(`/post/page-${i}`, page);
    for (const key of [
      '/post/hello',
      '/post/hello?page=2',
      '/post/hello#consent=accepted',
      '/post/hello?page=2#consent=rejected',
      '/gu/post/hello',
      '/gu/post/hello#consent=accepted',
    ]) {
      cache.set(key, page);
    }
    expect(cache.size()).toBe(200);
    const dropped = cache.invalidatePaths(['/post/hello']);
    expect(dropped).toBeGreaterThanOrEqual(3);
    expect(dropped).toBeLessThanOrEqual(6);
    expect(cache.size()).toBe(200 - dropped);
    expect(cache.get('/post/page-0')).not.toBeNull();
    expect(cache.get('/post/page-193')).not.toBeNull();
  });
});
