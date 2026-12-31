import { describe, expect, it } from 'vitest';
import { buildJsonLd, isAuthDiscoveryPath, siteEntityIds, twitterDomain } from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round-22 public/SEO: JSON-LD entity graph, twitter url/domain,
// auth-discovery well-known answers, feed scope category.
describe('site entity ids', () => {
  it('derives stable website/organization/article ids from the canonical', () => {
    expect(siteEntityIds('https://example.com/post/hello#comments')).toEqual({
      home: 'https://example.com/',
      website: 'https://example.com/#website',
      organization: 'https://example.com/#organization',
      webpage: 'https://example.com/post/hello',
      article: 'https://example.com/post/hello#article',
      primaryImage: 'https://example.com/post/hello#primaryimage',
    });
    expect(siteEntityIds('http://localhost:4321/about')?.website).toBe('http://localhost:4321/#website');
  });

  it('gives nothing for junk or non-http addresses', () => {
    for (const bad of ['', 'not a url', '/post/hello', 'javascript:alert(1)', 'ftp://example.com/x']) {
      expect(siteEntityIds(bad), bad).toBeNull();
    }
  });
});

describe('json-ld entity graph', () => {
  const base = { title: 'Hello', description: 'A post', url: 'https://example.com/post/hello', siteTitle: 'Example' };

  it('links the article to its website, publisher and primary image', () => {
    const ld = buildJsonLd({
      ...base,
      type: 'article',
      publishedAt: '2026-01-01T00:00:00Z',
      authorName: 'Ana',
      image: 'https://example.com/a.png',
      logoUrl: 'https://example.com/logo.png',
    });
    expect(ld).toMatchObject({
      '@id': 'https://example.com/post/hello#article',
      isPartOf: { '@id': 'https://example.com/#website' },
      thumbnailUrl: 'https://example.com/a.png',
      primaryImageOfPage: {
        '@id': 'https://example.com/post/hello#primaryimage',
        '@type': 'ImageObject',
        url: 'https://example.com/a.png',
      },
      publisher: {
        '@id': 'https://example.com/#organization',
        '@type': 'Organization',
        name: 'Example',
        url: 'https://example.com/',
        logo: { url: 'https://example.com/logo.png' },
      },
    });
    // The string image list stays as it was for existing readers.
    expect(ld.image).toEqual(['https://example.com/a.png']);
  });

  it('names the website and its publisher the same way on every page', () => {
    const ld = buildJsonLd({ ...base, type: 'website', url: 'https://example.com/about', logoUrl: 'https://example.com/logo.png' });
    expect(ld).toMatchObject({
      '@id': 'https://example.com/#website',
      url: 'https://example.com/',
      publisher: {
        '@id': 'https://example.com/#organization',
        '@type': 'Organization',
        name: 'Example',
        url: 'https://example.com/',
        logo: { url: 'https://example.com/logo.png' },
      },
    });
  });

  it('omits entity ids when the canonical is not an http address', () => {
    const ld = buildJsonLd({ ...base, type: 'article', url: '/post/hello', image: 'https://example.com/a.png' });
    expect(ld['@id']).toBeUndefined();
    expect(ld.isPartOf).toBeUndefined();
    expect(ld.primaryImageOfPage).toBeUndefined();
    expect(ld.publisher).toMatchObject({ name: 'Example' });
    expect((ld.publisher as Record<string, unknown>).url).toBeUndefined();
  });
});

describe('twitter domain', () => {
  it('is the canonical host, lower-cased, port kept', () => {
    expect(twitterDomain('https://WWW.Example.com/post/x')).toBe('www.example.com');
    expect(twitterDomain('http://localhost:4321/')).toBe('localhost:4321');
    expect(twitterDomain('not a url')).toBeNull();
    expect(twitterDomain('/post/x')).toBeNull();
  });
});

describe('auth discovery paths', () => {
  it('names the OAuth/OpenID discovery documents Mayo does not run', () => {
    for (const p of [
      '/.well-known/openid-configuration',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/v1/mcp',
      '/.well-known/oauth-authorization-server/tenant-1',
      '/.WELL-KNOWN/OpenID-Configuration',
    ]) {
      expect(isAuthDiscoveryPath(p), p).toBe(true);
      expect(isReservedPath(p), p).toBe(true);
    }
  });

  it('leaves other well-known addresses and junk suffixes alone', () => {
    for (const p of [
      '/.well-known/security.txt',
      '/.well-known/assetlinks.json',
      '/.well-known/openid-configuration/extra',
      '/.well-known/oauth-protected-resource/',
      '/.well-known/oauth-protected-resource/../admin',
      '/.well-known/oauth-protected-resource/a b',
      '/.well-known/oauth-protected-resource/a\\b',
      '/oauth-protected-resource',
    ]) {
      expect(isAuthDiscoveryPath(p), p).toBe(false);
    }
    expect(isReservedPath('/.well-known/assetlinks.json')).toBe(false);
  });
});
