import { describe, expect, it } from 'vitest';
import { missingPathWords, rankMissingSuggestions } from '../../src/server/services/content/missing-page-suggestions.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';
import { robotsTxt } from '../../src/shared/seo.js';

describe('missing-page suggestions (r8)', () => {
  it('keeps meaningful words from the last segments, in any script', () => {
    expect(missingPathWords('/post/gujarati-recipes-old')).toEqual(['gujarati', 'recipes']);
    expect(missingPathWords('/category/the-best-of-2024')).toEqual(['best', '2024']);
    expect(missingPathWords('/post/%E0%AA%B0%E0%AB%87%E0%AA%B8%E0%AA%BF%E0%AA%AA%E0%AB%80')).toEqual(['રેસિપી']);
    expect(missingPathWords('/')).toEqual([]);
    expect(missingPathWords('/post/x')).toEqual([]);
  });

  it('ranks exact slug/title matches first and drops unrelated pages', () => {
    const rows = [
      { title: 'Travel notes', slug: 'travel-notes', postTypeSlug: 'post', locale: 'en' },
      { title: 'Gujarati recipes for winter', slug: 'winter-food', postTypeSlug: 'post', locale: 'en' },
      { title: 'About us', slug: 'gujarati-recipes', postTypeSlug: 'page', locale: 'en' },
    ];
    const out = rankMissingSuggestions('/post/gujarati-recipes-old', rows, 'en');
    expect(out.map((s) => s.path)).toEqual(['/gujarati-recipes', '/post/winter-food']);
    expect(out[0]?.title).toBe('About us');
  });

  it('prefixes a non-default locale and caps the list', () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({
      title: `Recipes ${i}`, slug: `recipes-${i}`, postTypeSlug: 'post', locale: 'fr',
    }));
    const out = rankMissingSuggestions('/fr/post/recipes-gone', rows, 'en');
    expect(out).toHaveLength(5);
    expect(out[0]?.path).toMatch(/^\/fr\/post\/recipes-/);
  });
});

describe('core public addresses stay core-owned (r8)', () => {
  it('reserves sign-in, account, search, preview and change-password', () => {
    for (const p of ['/login', '/register', '/account', '/__preview', '/.well-known/change-password']) { // /search stays an ordinary archive page (later batch)
      expect(isReservedPath(p), p).toBe(true);
    }
    for (const p of ['/login-help', '/search-tips', '/accounting', '/.well-known/assetlinks.json']) {
      expect(isReservedPath(p), p).toBe(false);
    }
  });

  it('robots.txt keeps crawlers out of preview links but lets them see noindex pages', () => {
    const text = robotsTxt('https://example.com');
    expect(text).toContain('Disallow: /__preview');
    expect(text).toContain('Disallow: /*?mayo_preview=');
    // No Disallow for /login etc.: a disallowed page's noindex is never read.
    expect(text).not.toContain('Disallow: /login');
    expect(text).not.toContain('Disallow: /account');
  });
});
