import { describe, expect, it } from 'vitest';
import { canonicalUrl, canonicalHostRedirect, canonicalPathRedirect } from '../../src/server/services/content/canonical-url.js';
describe('canonicalUrl', () => {
  it('uses the configured site address, not the request', () => {
    expect(canonicalUrl('https://example.com/', '/blog/hello')).toBe('https://example.com/blog/hello');
    expect(canonicalUrl('https://example.com', '/')).toBe('https://example.com/');
  });

  it('drops tracking and filter parameters but keeps the page number past 1', () => {
    expect(canonicalUrl('https://example.com', '/blog', '?utm_source=x&q=1')).toBe('https://example.com/blog');
    expect(canonicalUrl('https://example.com', '/blog', '?page=3&utm=x')).toBe('https://example.com/blog?page=3');
    expect(canonicalUrl('https://example.com', '/blog', '?page=1')).toBe('https://example.com/blog');
    expect(canonicalUrl('https://example.com', '/blog', '?page=abc')).toBe('https://example.com/blog');
  });

  it('copes with a path without a leading slash', () => {
    expect(canonicalUrl('https://example.com', 'about')).toBe('https://example.com/about');
  });
});

describe('canonicalHostRedirect (task 119)', () => {
  const site = 'https://example.com';
  it('sends the www twin and plain http to the canonical address, keeping path and query', () => {
    expect(canonicalHostRedirect(site, { protocol: 'http', host: 'www.example.com', path: '/Post/', search: '?utm_source=x' }))
      .toBe('https://example.com/Post/?utm_source=x');
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'www.example.com', path: '/', search: '' }))
      .toBe('https://example.com/');
    expect(canonicalHostRedirect(site, { protocol: 'http', host: 'example.com', path: '/about', search: '' }))
      .toBe('https://example.com/about');
  });

  it('sends the bare domain to a canonical www address', () => {
    expect(canonicalHostRedirect('https://www.example.com', { protocol: 'https', host: 'example.com', path: '/a', search: '' }))
      .toBe('https://www.example.com/a');
  });

  it('leaves the canonical address, other hosts and local sites alone', () => {
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'example.com', path: '/a', search: '' })).toBeNull();
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'staging.example.com', path: '/a', search: '' })).toBeNull();
    expect(canonicalHostRedirect(site, { protocol: 'http', host: 'preview-123.vercel.app', path: '/a', search: '' })).toBeNull();
    expect(canonicalHostRedirect('http://localhost:4444', { protocol: 'http', host: 'www.localhost:4444', path: '/a', search: '' })).toBeNull();
    expect(canonicalHostRedirect('not a url', { protocol: 'http', host: 'www.example.com', path: '/a', search: '' })).toBeNull();
  });

  it('does not loop behind a proxy that already terminated https (forwarded proto, trust proxy off)', () => {
    expect(canonicalHostRedirect(site, { protocol: 'http', host: 'example.com', path: '/a', search: '', forwardedProto: 'https' })).toBeNull();
    // The www twin still moves, straight to the canonical https address.
    expect(canonicalHostRedirect(site, { protocol: 'http', host: 'www.example.com', path: '/a', search: '', forwardedProto: 'https' }))
      .toBe('https://example.com/a');
  });

  it('moves the trailing-dot and explicit-default-port spellings of the same host', () => {
    // example.com. and example.com:443 are the canonical host itself, not a
    // second copy to serve; the www spellings move like the plain twin.
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'example.com.', path: '/a', search: '' }))
      .toBe('https://example.com/a');
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'www.example.com.', path: '/a', search: '?x=1' }))
      .toBe('https://example.com/a?x=1');
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'example.com:443', path: '/a', search: '' }))
      .toBe('https://example.com/a');
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'www.example.com:443', path: '/a', search: '' }))
      .toBe('https://example.com/a');
    expect(canonicalHostRedirect(site, { protocol: 'http', host: 'www.example.com:80', path: '/a', search: '' }))
      .toBe('https://example.com/a');
    // A non-default port is another service and stays alone.
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'www.example.com:8443', path: '/a', search: '' })).toBeNull();
    expect(canonicalHostRedirect(site, { protocol: 'https', host: 'example.com..', path: '/a', search: '' })).toBeNull();
  });

  it('keeps a non-default canonical port and matches the twin on the same port', () => {
    expect(canonicalHostRedirect('https://example.com:8443', { protocol: 'https', host: 'www.example.com:8443', path: '/a', search: '' }))
      .toBe('https://example.com:8443/a');
    expect(canonicalHostRedirect('https://example.com:8443', { protocol: 'https', host: 'example.com:8443', path: '/a', search: '' })).toBeNull();
  });
});

describe('canonicalPathRedirect (task 119)', () => {
  it('lowercases and drops the trailing slash in one hop', () => {
    expect(canonicalPathRedirect('/Post/', '?page=2')).toBe('/post?page=2');
    expect(canonicalPathRedirect('/blog/Hello-World', '')).toBe('/blog/hello-world');
    expect(canonicalPathRedirect('/about/', '')).toBe('/about');
    expect(canonicalPathRedirect('//double//slash//', '')).toBe('/double/slash');
  });

  it('leaves canonical paths, the home page and encoded bytes alone', () => {
    expect(canonicalPathRedirect('/', '')).toBeNull();
    expect(canonicalPathRedirect('/post/hello-world', '?utm_source=x')).toBeNull();
    // Percent-encoded bytes are not ASCII letters in the path; decoding is the router's job.
    expect(canonicalPathRedirect('/caf%C3%A9', '')).toBeNull();
  });
});
