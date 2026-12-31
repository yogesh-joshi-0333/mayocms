import { describe, expect, it } from 'vitest';
import { articleMeta, cleanMetaText, hostMetaDocument, hostMetaXrd } from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round 17 public/SEO: article section/tags, shared-image alt text, host-meta discovery.
describe('r17 public seo14 helpers', () => {
  it('cleans meta text: collapses whitespace, drops controls, caps length, null when empty', () => {
    expect(cleanMetaText('  A  red\n\tkite\u0007 ')).toBe('A red kite');
    expect(cleanMetaText('   ')).toBeNull();
    expect(cleanMetaText(null)).toBeNull();
    expect(cleanMetaText(42)).toBeNull();
    expect(cleanMetaText('x'.repeat(500))!.length).toBe(200);
  });

  it('article meta: first category is the section, tags are cleaned, de-duplicated and capped', () => {
    expect(articleMeta([' News ', 'Guides'], ['Mayo', ' mayo ', '', 'SEO'])).toEqual({
      section: 'News',
      tags: ['Mayo', 'SEO'],
    });
    expect(articleMeta([], [])).toEqual({ section: null, tags: [] });
    expect(articleMeta(undefined, undefined)).toEqual({ section: null, tags: [] });
    const many = articleMeta(['S'], Array.from({ length: 15 }, (_, i) => `tag-${i}`));
    expect(many.tags).toHaveLength(10);
  });

  it('host-meta document points lrdd at the WebFinger template of this site', () => {
    expect(hostMetaDocument('https://example.com/blog/')).toEqual({
      subject: 'https://example.com',
      links: [
        {
          rel: 'lrdd',
          template: 'https://example.com/.well-known/webfinger?resource={uri}',
          type: 'application/jrd+json',
        },
      ],
    });
    // A junk site address never invents an origin: same-site template, no subject.
    expect(hostMetaDocument('not a url')).toEqual({
      links: [{ rel: 'lrdd', template: '/.well-known/webfinger?resource={uri}', type: 'application/jrd+json' }],
    });
    expect(hostMetaDocument('javascript:alert(1)').links[0]!.template).toBe('/.well-known/webfinger?resource={uri}');
  });

  it('host-meta XRD carries the same link, XML-escaped', () => {
    const xrd = hostMetaXrd('https://example.com');
    expect(xrd).toContain('<XRD xmlns="http://docs.oasis-open.org/ns/xri/xrd-1.0">');
    expect(xrd).toContain('<Subject>https://example.com</Subject>');
    expect(xrd).toContain(
      '<Link rel="lrdd" template="https://example.com/.well-known/webfinger?resource={uri}" type="application/jrd+json"/>'
    );
    expect(hostMetaXrd('junk')).not.toContain('<Subject>');
  });

  it('host-meta addresses are reserved exact paths only', () => {
    expect(isReservedPath('/.well-known/host-meta')).toBe(true);
    expect(isReservedPath('/.well-known/host-meta.json')).toBe(true);
    expect(isReservedPath('/.well-known/host-meta-guide')).toBe(false);
    expect(isReservedPath('/host-meta')).toBe(false);
  });
});
