import { describe, it, expect, afterEach } from 'vitest';
import { claimShortcode, expandShortcodes, parseShortcode, releasePluginShortcodes } from '../../src/server/services/plugins/shortcodes.js';

describe('shortcode parsing', () => {
  it('reads the name and quoted, unquoted and bare attributes', () => {
    expect(parseShortcode('[pricing plan="pro" size=\'big\' cols=3 featured]')).toEqual({
      name: 'pricing',
      attrs: { plan: 'pro', size: 'big', cols: '3', featured: 'true' },
    });
    expect(parseShortcode('  [gallery /]  ')).toEqual({ name: 'gallery', attrs: {} });
  });

  it('rejects anything that is not exactly one shortcode', () => {
    for (const text of ['text [x]', '[x] text', '[X]', '[1x]', '[x a="1"', '[x a="]"]', '[[x]]', '']) {
      expect(parseShortcode(text), text).toBeNull();
    }
  });
});

describe('shortcode names and expansion', () => {
  afterEach(() => {
    releasePluginShortcodes('a');
    releasePluginShortcodes('b');
  });

  it('a name belongs to the first plugin until it is released', () => {
    expect(claimShortcode('box', 'a')).toBeNull();
    expect(claimShortcode('box', 'a')).toBeNull();
    expect(claimShortcode('box', 'b')).toMatch(/already provided by the plugin "a"/);
    releasePluginShortcodes('a');
    expect(claimShortcode('box', 'b')).toBeNull();
    expect(claimShortcode('Bad Name', 'b')).toMatch(/Invalid/);
  });

  it('leaves content alone when no shortcode matches a registered name', async () => {
    const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: '[nobody]' }] }];
    expect(await expandShortcodes(blocks)).toBe(blocks);
  });
});
