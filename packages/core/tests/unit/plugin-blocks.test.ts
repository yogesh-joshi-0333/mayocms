import { describe, it, expect } from 'vitest';
import { buildShortcode } from '../../src/admin/editor/plugin-blocks.js';
import { parseShortcode } from '../../src/server/services/plugins/shortcodes.js';

describe('plugin blocks insert their shortcode', () => {
  const fields = [
    { key: 'plan', label: 'Plan', type: 'select' as const, options: ['pro'] },
    { key: 'title', label: 'Title', type: 'text' as const },
    { key: 'featured', label: 'Featured', type: 'boolean' as const },
    { key: 'note', label: 'Note', type: 'text' as const },
  ];

  it('writes set values, a bare flag for yes, and leaves empty values out', () => {
    const text = buildShortcode('pricing', fields, { plan: 'pro', title: 'Best "deal"] ever\n', featured: 'true', note: '' });
    expect(text).toBe('[pricing plan="pro" title="Best deal ever" featured]');
    // The server reads back exactly what the form set.
    expect(parseShortcode(text)).toEqual({ name: 'pricing', attrs: { plan: 'pro', title: 'Best deal ever', featured: 'true' } });
    expect(buildShortcode('pricing', fields, { featured: 'false' })).toBe('[pricing]');
  });
});
