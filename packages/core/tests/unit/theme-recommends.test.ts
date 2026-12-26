import { describe, expect, it } from 'vitest';
import { ThemeManifestSchema, unmetRecommendations } from '../../src/server/services/themes/theme-service.js';

const base = { slug: 'shop-theme', name: 'Shop', version: '1.0.0' };

describe('theme recommends', () => {
  it('older themes without recommends still parse', () => {
    expect(ThemeManifestSchema.safeParse(base).success).toBe(true);
    expect(unmetRecommendations(undefined, new Map())).toEqual([]);
  });

  it('rejects a bad slug or version range', () => {
    expect(ThemeManifestSchema.safeParse({ ...base, recommends: [{ slug: 'Bad Slug' }] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, recommends: [{ slug: 'mayo-shop', version: 'latest' }] }).success).toBe(false);
  });

  it('reports a missing or too old plugin and hides it when fine', () => {
    const rec = [{ slug: 'mayo-shop', version: '>=1.2.0' }];
    expect(unmetRecommendations(rec, new Map())).toEqual([{ slug: 'mayo-shop', version: '>=1.2.0', reason: 'missing' }]);
    expect(unmetRecommendations(rec, new Map([['mayo-shop', '1.1.0']]))).toEqual([{ slug: 'mayo-shop', version: '>=1.2.0', reason: 'too-old' }]);
    expect(unmetRecommendations(rec, new Map([['mayo-shop', '1.21.0']]))).toEqual([]);
  });
});
