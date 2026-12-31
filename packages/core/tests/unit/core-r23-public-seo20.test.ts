import { describe, expect, it } from 'vitest';
import { buildJsonLd, isServiceDiscoveryPath, seoDateTime, seoHttpUrl } from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round-23 public/SEO: JSON-LD/feed date + address cleaning, SearchAction
// EntryPoint shape, caldav/carddav/jmap discovery answers.
describe('core r23 public seo20 helpers', () => {
  it('reads a database timestamp without a zone as UTC, never local time', () => {
    // SQLite/MySQL CURRENT_TIMESTAMP shape: the stored value is UTC, so the
    // answer must not move with the server time zone.
    expect(seoDateTime('2026-12-25 10:00:00')).toBe('2026-12-25T10:00:00.000Z');
    expect(seoDateTime('2026-12-25 10:00:00.5')).toBe('2026-12-25T10:00:00.500Z');
    expect(seoDateTime('2026-12-25T10:00:00')).toBe('2026-12-25T10:00:00.000Z');
  });

  it('keeps a valid zoned datetime and drops junk dates', () => {
    expect(seoDateTime('2026-12-25T10:00:00+05:30')).toBe('2026-12-25T10:00:00+05:30');
    // PostgreSQL text shape: space separator, zone after the time.
    expect(seoDateTime('2026-12-25 10:00:00.123456+00')).toBe('2026-12-25T10:00:00.123456+00:00');
    expect(seoDateTime('2026-12-25T10:00:00.000Z')).toBe('2026-12-25T10:00:00.000Z');
    expect(seoDateTime('2026-12-25')).toBe('2026-12-25');
    for (const junk of ['', '  ', 'not a date', '2026-13-40 10:00:00', '2026-02-30 10:00:00', '2026-02-30', '2026-12-25T99:00:00Z', null, undefined]) {
      expect(seoDateTime(junk as never), String(junk)).toBeNull();
    }
  });

  it('keeps only http(s) addresses for structured data', () => {
    expect(seoHttpUrl('https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(seoHttpUrl(' http://example.com/a.png ')).toBe('http://example.com/a.png');
    for (const junk of ['', 'javascript:alert(1)', 'data:image/png;base64,x', '/uploads/a.png', '//example.com/a.png', null, undefined]) {
      expect(seoHttpUrl(junk as never), String(junk)).toBeNull();
    }
  });

  it('cleans article JSON-LD instead of printing junk dates, pictures or names', () => {
    const ld = buildJsonLd({
      type: 'article',
      title: 'Hello',
      description: '  ',
      url: 'https://example.com/post/hello',
      siteTitle: 'Example',
      publishedAt: '2026-12-25 10:00:00',
      modifiedAt: 'junk',
      authorName: '  ',
      image: 'javascript:alert(1)',
      logoUrl: '/logo.png',
    });
    expect(ld).toMatchObject({ datePublished: '2026-12-25T10:00:00.000Z', dateModified: '2026-12-25T10:00:00.000Z' });
    // Undefined fields never reach the printed JSON-LD.
    const printed = JSON.parse(JSON.stringify(ld)) as Record<string, unknown>;
    expect(printed).not.toHaveProperty('description');
    expect(printed).not.toHaveProperty('author');
    expect(printed).not.toHaveProperty('image');
    expect(ld.publisher).toEqual({ '@type': 'Organization', name: 'Example', logo: undefined });
  });

  it('names the site search as an EntryPoint with a urlTemplate', () => {
    const ld = buildJsonLd({ type: 'website', title: 'Example', url: 'https://example.com/about', siteTitle: 'Example' });
    expect(ld.potentialAction).toEqual({
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: 'https://example.com/search?q={search_term_string}' },
      'query-input': 'required name=search_term_string',
    });
  });

  it('owns only the caldav, carddav and jmap discovery addresses', () => {
    for (const path of ['/.well-known/caldav', '/.well-known/carddav', '/.well-known/jmap', '/.well-known/caldav/', '/.WELL-KNOWN/JMAP']) {
      expect(isServiceDiscoveryPath(path), path).toBe(true);
      expect(isReservedPath(path), path).toBe(true);
    }
    for (const path of ['/.well-known/caldav/extra', '/.well-known/assetlinks.json', '/caldav', '/.well-known/jmap.json']) {
      expect(isServiceDiscoveryPath(path), path).toBe(false);
      expect(isReservedPath(path), path).toBe(false);
    }
  });
});
