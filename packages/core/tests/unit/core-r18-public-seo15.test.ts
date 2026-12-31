import { describe, expect, it } from 'vitest';
import { appHeadMeta, browserConfigXml, checkedHexColor, ogImageSecureUrl, ogImageType } from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

// Round 18 public/SEO: Windows tile (browserconfig), app/pinned head meta,
// shared-image type/secure URL. Feed comment pointers are integration-only.
describe('r18 public seo15 helpers', () => {
  it('checked hex colour: only #rgb/#rrggbb, normalised, junk is null', () => {
    expect(checkedHexColor('#2563EB')).toBe('#2563eb');
    expect(checkedHexColor(' #abc ')).toBe('#aabbcc');
    expect(checkedHexColor('red')).toBeNull();
    expect(checkedHexColor('#2563eb; } body { display:none')).toBeNull();
    expect(checkedHexColor('')).toBeNull();
    expect(checkedHexColor(null)).toBeNull();
    expect(checkedHexColor(42)).toBeNull();
  });

  it('app head meta: cleaned capped app name, tile colour only when checked', () => {
    expect(appHeadMeta('  My\n\tSite\u0007 ', '#2563EB')).toEqual({ appName: 'My Site', tileColor: '#2563eb' });
    expect(appHeadMeta('   ', 'junk')).toEqual({ appName: null, tileColor: null });
    expect(appHeadMeta('x'.repeat(150), null).appName).toHaveLength(100);
    expect(appHeadMeta(undefined, undefined)).toEqual({ appName: null, tileColor: null });
  });

  it('browserconfig: tile logos from the icon, TileColor from the site colour, escaped', () => {
    const xml = browserConfigXml('https://example.com/blog/', '/uploads/icon.png?a=1&b=2', '#2563eb');
    expect(xml).toContain('<browserconfig><msapplication><tile>');
    expect(xml).toContain('<square70x70logo src="https://example.com/uploads/icon.png?a=1&amp;b=2"/>');
    expect(xml).toContain('<square150x150logo src="https://example.com/uploads/icon.png?a=1&amp;b=2"/>');
    expect(xml).toContain('<wide310x150logo src="https://example.com/uploads/icon.png?a=1&amp;b=2"/>');
    expect(xml).toContain('<square310x310logo src="https://example.com/uploads/icon.png?a=1&amp;b=2"/>');
    expect(xml).toContain('<TileColor>#2563eb</TileColor>');
  });

  it('browserconfig: no icon falls back to the default favicon, junk never invents an origin or colour', () => {
    const xml = browserConfigXml('not a url', 'javascript:alert(1)', 'red');
    expect(xml).toContain('src="/favicon.svg"');
    expect(xml).not.toContain('javascript:');
    expect(xml).not.toContain('<TileColor>');
    expect(browserConfigXml('https://example.com', 'https://cdn.example.com/i.png', null)).toContain(
      'src="https://cdn.example.com/i.png"'
    );
  });

  it('og image type from the file extension only, secure URL only when already https', () => {
    expect(ogImageType('https://example.com/a/photo.JPG?v=2')).toBe('image/jpeg');
    expect(ogImageType('/uploads/kite.webp')).toBe('image/webp');
    expect(ogImageType('https://example.com/a.svg#x')).toBe('image/svg+xml');
    expect(ogImageType('https://example.com/image?id=3')).toBeNull();
    expect(ogImageType('data:image/png;base64,AAAA')).toBeNull();
    expect(ogImageType(null)).toBeNull();
    expect(ogImageSecureUrl('https://example.com/a.png')).toBe('https://example.com/a.png');
    // An http image is never rewritten to an https address that may not exist.
    expect(ogImageSecureUrl('http://example.com/a.png')).toBeNull();
    expect(ogImageSecureUrl('/a.png')).toBeNull();
  });

  it('browserconfig is a reserved exact path only', () => {
    expect(isReservedPath('/browserconfig.xml')).toBe(true);
    expect(isReservedPath('/browserconfig-guide')).toBe(false);
    expect(isReservedPath('/browserconfig.xml/extra')).toBe(false);
  });
});
