import { describe, expect, it } from 'vitest';
import {
  fetchCatalogDocument,
  MAX_CATALOG_ITEMS,
  parseCatalogDocument,
} from '../../src/server/services/marketplace/marketplace-service.js';

// Task 19 leftover: one bad catalogue entry must not hide every good entry.
const good = (slug: string) => ({
  slug,
  kind: 'plugin',
  name: slug,
  version: '1.0.0',
  downloadUrl: `https://example.com/${slug}.zip`,
});

describe('parseCatalogDocument drops only the bad entries', () => {
  it('keeps good entries, drops invalid and duplicated ones, and counts them', () => {
    const parsed = parseCatalogDocument({
      items: [
        good('alpha'),
        { slug: 'Bad Slug!', kind: 'plugin', name: 'Bad', version: '1.0.0', downloadUrl: 'https://example.com/x.zip' },
        { slug: 'beta', kind: 'theme', name: 'Beta', version: '1.0.0', downloadUrl: 'not-a-url' },
        // A signed source theme with an unsigned compiled ZIP is invalid on its own.
        {
          slug: 'gamma', kind: 'theme', name: 'Gamma', version: '1.0.0',
          downloadUrl: 'https://example.com/gamma.zip',
          signature: `${'A'.repeat(86)}==`,
          compiled: { downloadUrl: 'https://example.com/gamma-compiled.zip', sha256: 'a'.repeat(64) },
        },
        good('alpha'),
        good('delta'),
        'not-an-object',
      ],
    });
    expect(parsed.items.map((i) => i.slug)).toEqual(['alpha', 'delta']);
    expect(parsed.dropped).toBe(5);
  });

  it('still refuses a document that is not a catalogue at all', () => {
    expect(() => parseCatalogDocument(null)).toThrow(/Invalid marketplace catalog/);
    expect(() => parseCatalogDocument({ items: 'nope' })).toThrow(/Invalid marketplace catalog/);
    expect(() => parseCatalogDocument([])).toThrow(/Invalid marketplace catalog/);
  });

  it('caps the entry count and counts the overflow as dropped', () => {
    const items = Array.from({ length: MAX_CATALOG_ITEMS + 3 }, (_, i) => good(`p-${i}`));
    const parsed = parseCatalogDocument({ items });
    expect(parsed.items).toHaveLength(MAX_CATALOG_ITEMS);
    expect(parsed.dropped).toBe(3);
  });

  it('fetchCatalogDocument reports dropped entries alongside the good ones', async () => {
    const fetchFn = async () => new Response(JSON.stringify({ items: [good('alpha'), { nope: true }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    const doc = await fetchCatalogDocument({ registryUrl: 'https://example.com/catalog.json', fetchFn: fetchFn as typeof fetch });
    expect(doc.items.map((i) => i.slug)).toEqual(['alpha']);
    expect(doc.dropped).toBe(1);
  });
});
