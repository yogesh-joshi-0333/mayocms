import { describe, expect, it } from 'vitest';
import { rowsForTarget } from '../../src/server/services/db/db-switch.js';

// PostgreSQL declares media_assets.variants_json and plugins.config_json NOT NULL
// with no default, while SQLite and MySQL allow NULL. A row copied as-is by
// db:switch (or restored from a logical backup) therefore failed the whole copy
// on PostgreSQL. The copy fills those two columns with '{}' instead.
describe('db:switch rows for a NOT NULL JSON column', () => {
  it('fills a NULL variantsJson with an empty object', () => {
    expect(rowsForTarget('mediaAssets', [{ id: 'm1', variantsJson: null }])).toEqual([{ id: 'm1', variantsJson: '{}' }]);
    expect(rowsForTarget('mediaAssets', [{ id: 'm1' }])).toEqual([{ id: 'm1', variantsJson: '{}' }]);
  });

  it('fills a NULL configJson with an empty object', () => {
    expect(rowsForTarget('plugins', [{ slug: 'p', configJson: null }])).toEqual([{ slug: 'p', configJson: '{}' }]);
  });

  it('keeps a stored value and leaves other tables alone', () => {
    const media = [{ id: 'm1', variantsJson: '{"checksum":"abc"}' }];
    expect(rowsForTarget('mediaAssets', media)).toEqual(media);
    const posts = [{ id: 'p1', excerpt: null }];
    expect(rowsForTarget('posts', posts)).toBe(posts);
  });

  it('does not change the source rows', () => {
    const rows = [{ id: 'm1', variantsJson: null }];
    rowsForTarget('mediaAssets', rows);
    expect(rows[0]!.variantsJson).toBeNull();
  });
});
