import { describe, expect, it } from 'vitest';
import {
  MarketplaceItemSchema,
  installOrUpdateFromMarketplace,
  updateStatus,
} from '../../src/server/services/marketplace/marketplace-service.js';

const base = {
  slug: 'shop',
  kind: 'plugin',
  name: 'Shop',
  version: '2.0.0',
  downloadUrl: 'http://127.0.0.1:9/shop.zip',
  sha256: 'a'.repeat(64),
};

describe('the "mayo" range on marketplace catalogue items', () => {
  it('keeps the range on the parsed item', () => {
    expect(MarketplaceItemSchema.parse({ ...base, mayo: '>=0.1.0' }).mayo).toBe('>=0.1.0');
  });

  it('does not offer an update that needs a newer Mayo', () => {
    const fits = MarketplaceItemSchema.parse({ ...base, mayo: '>=0.0.1' });
    const tooNew = MarketplaceItemSchema.parse({ ...base, mayo: '>=99.0.0' });
    const unreadable = MarketplaceItemSchema.parse({ ...base, mayo: 'latest || next' });
    expect(updateStatus(fits, '1.0.0')).toEqual({ updateAvailable: true });
    expect(updateStatus(tooNew, '1.0.0')).toMatchObject({ updateAvailable: false, incompatible: expect.stringContaining('>=99.0.0') });
    expect(updateStatus(unreadable, '1.0.0').updateAvailable).toBe(false);
    expect(updateStatus(MarketplaceItemSchema.parse(base), '1.0.0')).toEqual({ updateAvailable: true });
  });

  it('refuses to install before downloading when the item needs a newer Mayo', async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ items: [{ ...base, mayo: '>=99.0.0' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await expect(
      installOrUpdateFromMarketplace({} as never, 'shop', 'plugin', '.', { registryUrl: 'http://127.0.0.1:9/catalog.json', fetchFn }),
    ).rejects.toMatchObject({ code: 'INCOMPATIBLE_MAYO', httpStatus: 409 });
    expect(urls).toEqual(['http://127.0.0.1:9/catalog.json']);
  });
});
