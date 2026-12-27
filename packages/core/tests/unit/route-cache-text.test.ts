import { describe, it, expect } from 'vitest';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';

describe('page cache: feed and sitemap text', () => {
  it('builds the text once and serves the stored copy until the cache is cleared', async () => {
    const cache = new RouteCache(10, 60_000, () => null);
    let builds = 0;
    const build = async (): Promise<string> => `<xml>${++builds}</xml>`;
    expect(await cache.cachedText('xml:feed', build)).toBe('<xml>1</xml>');
    expect(await cache.cachedText('xml:feed', build)).toBe('<xml>1</xml>');
    expect(builds).toBe(1);
    cache.invalidateAll();
    expect(await cache.cachedText('xml:feed', build)).toBe('<xml>2</xml>');
  });

  it('builds once for many visitors at the same time', async () => {
    const cache = new RouteCache(10, 60_000, () => null);
    let builds = 0;
    const build = async (): Promise<string> => {
      builds += 1;
      await new Promise((r) => setTimeout(r, 20));
      return 'ok';
    };
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => cache.cachedText('xml:sitemap', build)));
    expect(all).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(builds).toBe(1);
  });

  it('does not store a missing result (null) and does not keep a failed build', async () => {
    const cache = new RouteCache(10, 60_000, () => null);
    expect(await cache.cachedText('xml:sitemap-9', async () => null)).toBeNull();
    await expect(cache.cachedText('xml:sitemap-9', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await cache.cachedText('xml:sitemap-9', async () => 'later')).toBe('later');
  });
});
