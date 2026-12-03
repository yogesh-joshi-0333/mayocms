import { describe, expect, it } from 'vitest';
import { fetchMarketplaceCatalog, MarketplaceError } from '../../src/server/services/marketplace/marketplace-service.js';

// An unreachable or broken marketplace must give a clear 502 MarketplaceError, never a generic 500.
describe('marketplace catalog when the registry is unreachable or broken', () => {
  const registryUrl = 'https://marketplace.example.test/catalog.json';

  it('turns a network failure (DNS, offline, timeout) into MARKETPLACE_UNAVAILABLE', async () => {
    const fetchFn = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const err = await fetchMarketplaceCatalog({ registryUrl, fetchFn }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarketplaceError);
    expect(err).toMatchObject({ code: 'MARKETPLACE_UNAVAILABLE', httpStatus: 502 });
  });

  it('turns a non-JSON answer (an HTML page) into INVALID_CATALOG', async () => {
    const fetchFn = (async () =>
      new Response('<!doctype html><title>Not found</title>', { status: 200, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
    const err = await fetchMarketplaceCatalog({ registryUrl, fetchFn }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarketplaceError);
    expect(err).toMatchObject({ code: 'INVALID_CATALOG', httpStatus: 502 });
  });
});
