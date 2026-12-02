import { afterEach, describe, expect, it } from 'vitest';
import { applyThemeFilter } from '../../src/server/theme-api.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

describe('applyThemeFilter sanitises plugin output for wp_head / wp_footer', () => {
  afterEach(() => pluginEngine.removeAllForPlugin('evil'));

  it('keeps only safe meta tags in wp_head', async () => {
    pluginEngine.filters.on(
      'wp_head',
      (v: string) => `${v}<meta name="robots" content="index"><script>alert(1)</script><meta http-equiv="refresh" content="0;url=https://evil.test">`,
      10,
      'evil'
    );
    const html = await applyThemeFilter('wp_head', '');
    expect(html).toContain('name="robots"');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('http-equiv');
  });

  it('strips scripts and event handlers from wp_footer', async () => {
    pluginEngine.filters.on('wp_footer', () => '<p onclick="steal()">Hi</p><script src="https://evil.test/x.js"></script>', 10, 'evil');
    const html = await applyThemeFilter('wp_footer', '');
    expect(html).toContain('Hi');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onclick');
  });
});
