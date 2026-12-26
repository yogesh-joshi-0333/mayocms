import { describe, expect, it } from 'vitest';
import { fetchMarketplaceCatalog, MarketplaceError, MarketplaceItemSchema } from '../../src/server/services/marketplace/marketplace-service.js';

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

describe('marketplace catalog address (security follow-up F17)', () => {
  const empty = (async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

  it('refuses a plain-http catalogue address, except on this computer (development and tests)', async () => {
    const insecure = await fetchMarketplaceCatalog({ registryUrl: 'http://marketplace.example.test/catalog.json', fetchFn: empty }).catch((e: unknown) => e);
    expect(insecure).toBeInstanceOf(MarketplaceError);
    expect(insecure).toMatchObject({ code: 'INSECURE_MARKETPLACE_URL', httpStatus: 400 });
    await expect(fetchMarketplaceCatalog({ registryUrl: 'http://127.0.0.1:9/catalog.json', fetchFn: empty })).resolves.toEqual([]);
    await expect(fetchMarketplaceCatalog({ registryUrl: 'http://localhost:9/catalog.json', fetchFn: empty })).resolves.toEqual([]);
    await expect(fetchMarketplaceCatalog({ registryUrl: 'ftp://example.test/catalog.json', fetchFn: empty })).rejects.toMatchObject({ code: 'INSECURE_MARKETPLACE_URL' });
  });

  it('does not follow redirects when fetching the catalogue', async () => {
    let init: RequestInit | undefined;
    const fetchFn = (async (_url: unknown, i?: RequestInit) => {
      init = i;
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    await fetchMarketplaceCatalog({ registryUrl: 'https://marketplace.example.test/catalog.json', fetchFn });
    expect(init?.redirect).toBe('error');
  });
});

describe('marketplace catalog price and tags', () => {
  it('defaults price to "free" and keeps tags and screenshotUrl', async () => {
    const item = { slug: 'mac', kind: 'theme', name: 'MAC', version: '1.0.0', downloadUrl: 'https://example.test/mac.zip' };
    const fetchFn = (async () =>
      new Response(JSON.stringify({ items: [item, { ...item, slug: 'pro', price: '$29', tags: ['free', 'astro'], screenshotUrl: 'https://example.test/s.png' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const items = await fetchMarketplaceCatalog({ registryUrl: 'https://example.test/catalog.json', fetchFn });
    expect(items[0]).toMatchObject({ price: 'free', tags: [] });
    expect(items[1]).toMatchObject({ price: '$29', tags: ['free', 'astro'], screenshotUrl: 'https://example.test/s.png' });
  });
});

describe('paid marketplace items', () => {
  it('are never downloaded without a licence key', async () => {
    const { installOrUpdateFromMarketplace } = await import('../../src/server/services/marketplace/marketplace-service.js');
    const fetchFn = (async () =>
      new Response(JSON.stringify({ items: [{ slug: 'pro', kind: 'theme', name: 'Pro', version: '1.0.0', price: '$29', downloadUrl: 'https://example.test/pro.zip' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const err = await installOrUpdateFromMarketplace({} as never, 'pro', 'theme', 'unused', { registryUrl: 'https://example.test/catalog.json', fetchFn }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'LICENCE_REQUIRED', httpStatus: 402 });
  });
});

describe('marketplace demoUrl', () => {
  it('accepts https and refuses http and javascript addresses', () => {
    const base = { slug: 'a', kind: 'theme', name: 'A', version: '1.0.0', description: 'd', author: 'x', downloadUrl: 'https://example.test/a.zip' };
    expect(MarketplaceItemSchema.safeParse({ ...base, demoUrl: 'https://demo.example.test/' }).success).toBe(true);
    expect(MarketplaceItemSchema.safeParse({ ...base, demoUrl: 'http://demo.example.test/' }).success).toBe(false);
    expect(MarketplaceItemSchema.safeParse({ ...base, demoUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(MarketplaceItemSchema.safeParse(base).success).toBe(true);
  });
});
