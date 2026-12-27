import { describe, it, expect } from 'vitest';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';

const page = { html: '<p>x</p>', statusCode: 200, contentType: 'text/html' };

describe('page cache: one render for many visitors of the same page', () => {
  it('lets only the first visitor of a missing page render it', () => {
    const cache = new RouteCache(10, 60_000, () => null);
    const done = cache.startRender('/a');
    expect(done).toBeTypeOf('function');
    expect(cache.startRender('/a')).toBeNull();
    // another page is independent
    expect(cache.startRender('/b')).toBeTypeOf('function');
    done?.();
    expect(cache.startRender('/a')).toBeTypeOf('function');
  });

  it('wakes the waiting visitors when the render ends and they find the page', async () => {
    const cache = new RouteCache(10, 60_000, () => null);
    const done = cache.startRender('/a');
    const waited = cache.waitForRender('/a', 5_000);
    cache.set('/a', page);
    done?.();
    await waited;
    expect(cache.get('/a')?.html).toBe('<p>x</p>');
  });

  it('does not wait longer than the limit when the render never ends', async () => {
    const cache = new RouteCache(10, 60_000, () => null);
    cache.startRender('/a');
    const t0 = Date.now();
    await cache.waitForRender('/a', 30);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('returns at once when nobody renders the page', async () => {
    const cache = new RouteCache(10, 60_000, () => null);
    await cache.waitForRender('/none', 5_000);
  });

  it('calling the finish function twice is harmless and does not free a newer render', () => {
    const cache = new RouteCache(10, 60_000, () => null);
    const first = cache.startRender('/a');
    first?.();
    const second = cache.startRender('/a');
    first?.();
    expect(cache.startRender('/a')).toBeNull();
    second?.();
  });
});
