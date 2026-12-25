import { describe, it, expect } from 'vitest';
import { deprecationHeaders, deprecated } from '../../src/server/http/api-version.js';

describe('deprecation helper (API-VER-001)', () => {
  it('builds Deprecation, Sunset and Link headers', () => {
    const h = deprecationHeaders({
      deprecatedAt: '2027-01-01T00:00:00Z',
      sunsetAt: '2027-07-01T00:00:00Z',
      successor: '/api/v2/posts',
    });
    expect(h.Deprecation).toBe('@1798761600');
    expect(h.Sunset).toBe('Thu, 01 Jul 2027 00:00:00 GMT');
    expect(h.Link).toBe('</api/v2/posts>; rel="successor-version"');
  });
  it('omits optional headers', () => {
    expect(Object.keys(deprecationHeaders({ deprecatedAt: new Date(0) }))).toEqual(['Deprecation']);
  });
  it('rejects bad dates and header injection', () => {
    expect(() => deprecationHeaders({ deprecatedAt: 'nope' })).toThrow();
    expect(() => deprecationHeaders({ deprecatedAt: new Date(0), successor: '/x>\r\nSet-Cookie: a' })).toThrow();
  });
  it('middleware sets headers and calls next', () => {
    const set: Record<string, string> = {};
    let called = false;
    deprecated({ deprecatedAt: new Date(0) })({}, { setHeader: (k, v) => { set[k] = v; } }, () => { called = true; });
    expect(set.Deprecation).toBe('@0');
    expect(called).toBe(true);
  });
});
