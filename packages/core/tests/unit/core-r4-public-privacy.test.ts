import { describe, it, expect } from 'vitest';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';
import { cacheTagsForPath, parsePublicCacheSMaxAge } from '../../src/server/services/cache/public-cache-settings.js';
import { consentScriptTags, sanitizeSlotHtml } from '../../src/server/services/plugins/site-slots.js';
import { llmsFullItem } from '../../src/server/services/content/llms-full.js';
import { formFieldVisible } from '../../src/plugins/form-builder/form-service.js';

describe('round-4 public/privacy units', () => {
  it('route cache: MB cap evicts LRU, oversize never kept, tag purge drops only tagged', () => {
    const cache = new RouteCache(10, 60_000, () => null, 0, 100);
    cache.set('/a', { html: 'x'.repeat(60), statusCode: 200, contentType: 'text/html', tags: ['post:a'] });
    cache.set('/b', { html: 'y'.repeat(60), statusCode: 200, contentType: 'text/html', tags: ['post:b'] });
    expect(cache.get('/a')).toBeNull(); // evicted for the byte cap
    expect(cache.stats().bytes).toBe(60);
    cache.set('/huge', { html: 'z'.repeat(101), statusCode: 200, contentType: 'text/html' });
    expect(cache.get('/huge')).toBeNull();
    expect(cache.invalidateTags(['post:b'])).toBe(1);
    expect(cache.size()).toBe(0);
    expect(cache.invalidateTags([])).toBe(0);
  });

  it('s-maxage parsing and path tags', () => {
    expect(parsePublicCacheSMaxAge(undefined)).toBe(600);
    expect(parsePublicCacheSMaxAge('0')).toBe(0);
    expect(parsePublicCacheSMaxAge('999999')).toBe(86_400);
    expect(parsePublicCacheSMaxAge('junk')).toBe(600);
    expect(cacheTagsForPath('/post/hello/')).toContain('post:hello');
    expect(cacheTagsForPath('/')).toContain('home');
  });

  it('consent scripts: absent before consent, present after, same-site .js only', () => {
    const value = {
      scripts: [
        { src: '/plugin-assets/stats/analytics.js', category: 'analytics' },
        { src: '/plugin-assets/stats/core.js', category: 'necessary' },
        { src: 'https://evil.example/x.js', category: 'necessary' },
        { src: '//evil.example/x.js', category: 'necessary' },
      ],
    };
    const before = consentScriptTags('body:end', value, { consent: null });
    expect(before).toContain('core.js');
    expect(before).not.toContain('analytics.js');
    expect(before).not.toContain('evil.example');
    expect(consentScriptTags('body:end', value, { consent: 'accepted' })).toContain('analytics.js');
    expect(
      consentScriptTags('body:end', value, { consent: 'declined', consentCategories: ['analytics'] })
    ).toContain('analytics.js');
    expect(consentScriptTags('post:after-content', value, { consent: 'accepted' })).toBe('');
    expect(sanitizeSlotHtml('head', { html: '<meta name="x" content="y">', ...value }, { consent: null })).toContain('core.js');
  });

  it('llms-full item shape and form condition visibility', () => {
    const item = llmsFullItem({ title: ' Hello  world ', url: 'https://x.test/post/a', updatedAt: '2026-01-01', excerpt: 'Short', bodyText: 'Body text' });
    expect(item).toContain('## Hello world');
    expect(item).toContain('Source: https://x.test/post/a');
    expect(item).toContain('Body text');
    const field = { key: 'detail', label: 'Detail', type: 'text' as const, required: true, showIf: { field: 'kind', equals: 'other' } };
    expect(formFieldVisible(field, { kind: 'other' })).toBe(true);
    expect(formFieldVisible(field, { kind: 'a' })).toBe(false);
  });
});
