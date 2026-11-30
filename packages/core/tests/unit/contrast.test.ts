import { describe, it, expect } from 'vitest';
import { brandStyle, contrastRatio, ensureContrast, readableTextColor } from '../../src/shared/contrast.js';

describe('item 14: brand colour contrast (WCAG 2.2 AA)', () => {
  it('computes contrast like WCAG', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 0);
    expect(contrastRatio('#3b82f6', '#ffffff')).toBeCloseTo(3.68, 1);
  });

  it('picks readable text for any brand colour (>= 4.5:1)', () => {
    for (const bg of ['#2563eb', '#3b82f6', '#facc15', '#16a34a', '#0f172a', '#ffffff', '#ec4899']) {
      expect(contrastRatio(readableTextColor(bg), bg)).toBeGreaterThanOrEqual(4.5);
    }
    expect(readableTextColor('#2563eb')).toBe('#ffffff'); // default brand keeps white text
    expect(brandStyle(undefined)).toEqual({ backgroundColor: '#2563eb', color: '#ffffff' });
  });

  it('adjusts a brand colour so it can be used as text on white', () => {
    for (const c of ['#3b82f6', '#facc15', '#22d3ee', '#2563eb']) {
      expect(contrastRatio(ensureContrast(c), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    }
    expect(ensureContrast('#1e3a8a')).toBe('#1e3a8a'); // already fine: unchanged
  });
});

describe('admin accent colours', () => {
  it('draws two-colour mixes as gradients with text readable on both ends', async () => {
    const { accentStyle, contrastRatio } = await import('../../src/shared/contrast.js');
    const { ADMIN_PRESETS } = await import('../../src/admin/ui.js');
    expect(accentStyle('#6d28d9,#0e7490')).toMatchObject({ backgroundImage: 'linear-gradient(135deg, #6d28d9, #0e7490)', color: '#ffffff' });
    expect(accentStyle('not-a-colour')).toEqual({ backgroundColor: '#111113', color: '#ffffff' });
    for (const p of ADMIN_PRESETS) {
      const s = accentStyle(p.value);
      const ends = p.value.split(',');
      for (const c of ends) expect(contrastRatio(c, s.color), `${p.label} ${c}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
