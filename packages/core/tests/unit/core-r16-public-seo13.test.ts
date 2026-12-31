import { describe, it, expect } from 'vitest';
import {
  passkeyEndpointsDocument,
  nodeInfoDiscoveryDocument,
  nodeInfoDocument,
  parseWebFingerResource,
  webFingerDocument,
} from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round 16 public/SEO: passkey endpoints, NodeInfo and WebFinger discovery.
describe('r16 public seo13 helpers', () => {
  it('points passkey enrolment and management at the account page', () => {
    expect(passkeyEndpointsDocument('https://example.test/')).toEqual({
      enroll: 'https://example.test/admin/account',
      manage: 'https://example.test/admin/account',
    });
    // A junk site address never leaks into the document.
    expect(passkeyEndpointsDocument('not a url')).toEqual({ enroll: '/admin/account', manage: '/admin/account' });
  });

  it('builds the NodeInfo discovery and 2.1 documents', () => {
    expect(nodeInfoDiscoveryDocument('https://example.test')).toEqual({
      links: [{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1', href: 'https://example.test/nodeinfo/2.1' }],
    });
    const doc = nodeInfoDocument({
      version: '0.1.0',
      openRegistrations: false,
      nodeName: 'Example',
      nodeDescription: 'A site',
      users: { total: 3, activeHalfyear: 2, activeMonth: 1 },
      localPosts: 5,
      localComments: 7,
    });
    expect(doc.version).toBe('2.1');
    expect(doc.software).toEqual({ name: 'mayocms', version: '0.1.0' });
    expect(doc.protocols).toEqual([]);
    expect(doc.services).toEqual({ inbound: [], outbound: [] });
    expect(doc.openRegistrations).toBe(false);
    expect(doc.usage).toEqual({ users: { total: 3, activeHalfyear: 2, activeMonth: 1 }, localPosts: 5, localComments: 7 });
    expect(doc.metadata).toEqual({ nodeName: 'Example', nodeDescription: 'A site' });
  });

  it('parses WebFinger resources for this site only', () => {
    expect(parseWebFingerResource('acct:admin@example.test', 'https://example.test')).toBe('admin');
    expect(parseWebFingerResource('acct:admin@EXAMPLE.test', 'https://example.test')).toBe('admin');
    expect(parseWebFingerResource('https://example.test/author/admin', 'https://example.test')).toBe('admin');
    expect(parseWebFingerResource('acct:admin@other.test', 'https://example.test')).toBeNull();
    expect(parseWebFingerResource('https://other.test/author/admin', 'https://example.test')).toBeNull();
    expect(parseWebFingerResource('acct:@example.test', 'https://example.test')).toBeNull();
    expect(parseWebFingerResource('admin@example.test', 'https://example.test')).toBeNull();
    expect(parseWebFingerResource('', 'https://example.test')).toBeNull();
    expect(parseWebFingerResource(undefined, 'https://example.test')).toBeNull();
  });

  it('builds a WebFinger JRD with profile, feed and avatar links', () => {
    const doc = webFingerDocument({
      siteUrl: 'https://example.test/',
      username: 'admin',
      avatarUrl: '/uploads/avatar.webp',
    });
    expect(doc.subject).toBe('acct:admin@example.test');
    expect(doc.aliases).toEqual(['https://example.test/author/admin']);
    expect(doc.links).toContainEqual({ rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: 'https://example.test/author/admin' });
    expect(doc.links).toContainEqual({ rel: 'alternate', type: 'application/rss+xml', href: 'https://example.test/author/admin/feed.xml' });
    expect(doc.links).toContainEqual({ rel: 'http://webfinger.net/rel/avatar', href: 'https://example.test/uploads/avatar.webp' });
    // No avatar, or an unsafe one, means no avatar link.
    const bare = webFingerDocument({ siteUrl: 'https://example.test', username: 'admin', avatarUrl: 'javascript:alert(1)' });
    expect(bare.links.some((l) => l.rel.endsWith('/avatar'))).toBe(false);
  });

  it('reserves only the exact discovery addresses', () => {
    for (const path of ['/.well-known/passkey-endpoints', '/.well-known/nodeinfo', '/.well-known/webfinger', '/nodeinfo/2.1']) {
      expect(isReservedPath(path), path).toBe(true);
    }
    expect(isReservedPath('/.well-known/webfinger/extra')).toBe(false);
    expect(isReservedPath('/nodeinfo')).toBe(false);
    expect(isReservedPath('/nodeinfo-guide')).toBe(false);
  });
});
