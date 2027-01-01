import { describe, it, expect } from 'vitest';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';
import { cacheTagsForPath } from '../../src/server/services/cache/public-cache-settings.js';
import { sendPublicText } from '../../src/server/services/cache/conditional.js';
import { apiEtagMiddleware } from '../../src/server/middleware/api-etag.js';
import { etagOf, ifMatchFailed } from '../../src/server/http/etag.js';

// Tasks 121/122 leftovers: byte accounting after a full purge, tag purge of
// locale copies, case-insensitive no-store on API answers, weak If-Match.
describe('perf/cache leftovers (121/122)', () => {
  it('invalidateAll frees the byte budget, not only the entries', () => {
    const cache = new RouteCache(10, 60_000, () => null, 0, 100);
    cache.set('/a', { html: 'x'.repeat(90), statusCode: 200, contentType: 'text/html' });
    expect(cache.stats().bytes).toBe(90);
    expect(cache.invalidateAll()).toBe(1);
    expect(cache.stats().bytes).toBe(0);
    // The cap is usable again: two pages totalling the cap both stay.
    cache.set('/b', { html: 'y'.repeat(60), statusCode: 200, contentType: 'text/html' });
    cache.set('/c', { html: 'z'.repeat(40), statusCode: 200, contentType: 'text/html' });
    expect(cache.get('/b')).not.toBeNull();
    expect(cache.get('/c')).not.toBeNull();
    expect(cache.stats().bytes).toBe(100);
  });

  it('tag purge counts as invalidated in the stats', () => {
    const cache = new RouteCache(10, 60_000, () => null);
    cache.set('/a', { html: 'a', statusCode: 200, contentType: 'text/html', tags: ['post:a'] });
    cache.set('/b', { html: 'b', statusCode: 200, contentType: 'text/html', tags: ['post:b'] });
    expect(cache.invalidateTags(['post:a'])).toBe(1);
    expect(cache.stats().invalidated).toBe(1);
    expect(cache.get('/b')).not.toBeNull();
  });

  it('a page that grows past the byte cap drops its stale stored copy', () => {
    const cache = new RouteCache(10, 60_000, () => null, 0, 100);
    cache.set('/a', { html: 'x'.repeat(50), statusCode: 200, contentType: 'text/html' });
    cache.set('/a', { html: 'x'.repeat(101), statusCode: 200, contentType: 'text/html' });
    expect(cache.get('/a')).toBeNull();
    expect(cache.stats().bytes).toBe(0);
  });

  it('locale copies carry the canonical purge tags as well as their own path', () => {
    const tags = cacheTagsForPath('/gu/post/hello');
    expect(tags).toContain('path:/gu/post/hello');
    expect(tags).toContain('type:post');
    expect(tags).toContain('post:hello');
    expect(cacheTagsForPath('/en-GB/post/hello')).toContain('post:hello');
    expect(cacheTagsForPath('/gu')).toContain('home');
    // No locale prefix: unchanged.
    expect(cacheTagsForPath('/post/hello')).toEqual(['page', 'path:/post/hello', 'type:post', 'post:hello']);
    expect(cacheTagsForPath('/')).toContain('home');
  });

  it('public text documents state the shared-cache lifetime and clamp junk', () => {
    const run = (maxAgeSeconds?: number) => {
      const headers = new Map<string, string>();
      const res = {
        setHeader: (k: string, v: string) => headers.set(k.toLowerCase(), v),
        status: () => res,
        end: () => res,
        type: () => res,
        send: () => res,
      };
      const req = { headers: {} };
      sendPublicText(req as never, res as never, 'body', { contentType: 'text/plain', maxAgeSeconds });
      return headers.get('cache-control');
    };
    expect(run()).toContain('s-maxage=300');
    expect(run(60)).toContain('max-age=60');
    expect(run(60)).toContain('s-maxage=60');
    expect(run(Number.NaN)).not.toContain('NaN');
    expect(run(-5)).toContain('max-age=0');
  });

  it('API ETag middleware honours no-store whatever its letter case', () => {
    const headers = new Map<string, string>([['cache-control', 'Private, No-Store']]);
    let sent: unknown;
    let statusCode = 200;
    const res = {
      get statusCode() { return statusCode; },
      setHeader: (k: string, v: string) => headers.set(k.toLowerCase(), v),
      getHeader: (k: string) => headers.get(k.toLowerCase()),
      status: (code: number) => { statusCode = code; return res; },
      end: () => res,
      send: (body: unknown) => { sent = body; return res; },
      json: (body: unknown) => { sent = body; return res; },
    };
    const req = { method: 'GET', path: '/api/v1/settings', headers: { 'if-none-match': '*' } };
    apiEtagMiddleware()(req as never, res as never, () => {});
    res.json({ ok: true });
    expect(statusCode).toBe(200);
    expect(sent).toEqual({ ok: true });
    expect(headers.has('etag')).toBe(false);
  });

  it('a weak validator never passes an If-Match write guard', () => {
    const current = { title: 'Hello' };
    const etag = etagOf(current);
    const req = (header: string) => ({ header: () => header }) as never;
    expect(ifMatchFailed(req(etag), current)).toBe(false);
    expect(ifMatchFailed(req(`W/${etag}`), current)).toBe(true);
    expect(ifMatchFailed(req('*'), current)).toBe(false);
    expect(ifMatchFailed(req('"other"'), current)).toBe(true);
  });

  it('etagOf survives a value JSON cannot represent', () => {
    expect(etagOf(undefined)).toMatch(/^"[0-9a-f]{64}"$/);
    expect(etagOf(undefined)).toBe(etagOf(null));
  });
});
