import { describe, expect, it } from 'vitest';
import { loadEnvConfig } from '../../src/server/config/env.js';
import {
  generateMarketplaceKeypair,
  parseMarketplaceKeys,
  signCatalogEntry,
  verifyCatalogEntry,
} from '../../src/server/services/marketplace/package-signing.js';
import { withoutForgedEntries, type MarketplaceItem } from '../../src/server/services/marketplace/marketplace-service.js';

const pair = generateMarketplaceKeypair('test-key');
const key = parseMarketplaceKeys(`test-key:${pair.publicKey}`).get('test-key')!;
const entry = {
  slug: 'shop',
  kind: 'plugin',
  name: 'Shop',
  version: '1.0.0',
  downloadUrl: 'https://store.example/shop.zip',
  price: '$2',
  buyUrl: 'https://store.example/buy/shop',
  permissions: ['hooks:content'],
  publisherKeyId: 'test-key',
};

describe('catalogue entry signatures', () => {
  it('verifies the entry it signed, whatever the order of its fields', () => {
    const sig = signCatalogEntry(entry, pair.privateKeyPem);
    expect(verifyCatalogEntry({ ...entry }, sig, key)).toBe(true);
    expect(verifyCatalogEntry(Object.fromEntries(Object.entries(entry).reverse()), sig, key)).toBe(true);
  });

  it('fails when the price, buy link or permissions are changed', () => {
    const sig = signCatalogEntry(entry, pair.privateKeyPem);
    expect(verifyCatalogEntry({ ...entry, price: 'free' }, sig, key)).toBe(false);
    expect(verifyCatalogEntry({ ...entry, buyUrl: 'https://evil.example/buy' }, sig, key)).toBe(false);
    expect(verifyCatalogEntry({ ...entry, permissions: ['hooks:content', 'http:fetch:evil.example'] }, sig, key)).toBe(false);
  });

  it('drops a forged signed entry and keeps unsigned ones', () => {
    process.env.MAYO_MARKETPLACE_KEYS = `test-key:${pair.publicKey}`;
    loadEnvConfig(true);
    const good = { ...entry, metaSignature: signCatalogEntry(entry, pair.privateKeyPem) };
    const forged = { ...good, buyUrl: 'https://evil.example/buy' };
    const unsigned = { ...entry, slug: 'other' };
    const kept = withoutForgedEntries([good, forged, unsigned] as unknown as MarketplaceItem[], 'https://catalog.example/c.json');
    expect(kept.map((i) => `${i.slug}:${i.buyUrl}`)).toEqual([`shop:${entry.buyUrl}`, `other:${entry.buyUrl}`]);
    delete process.env.MAYO_MARKETPLACE_KEYS;
    loadEnvConfig(true);
  });

  it('drops a signed entry whose key is not trusted', () => {
    delete process.env.MAYO_MARKETPLACE_KEYS;
    loadEnvConfig(true);
    const signed = { ...entry, metaSignature: signCatalogEntry(entry, pair.privateKeyPem) };
    expect(withoutForgedEntries([signed] as unknown as MarketplaceItem[], 'https://catalog.example/c.json')).toEqual([]);
  });
});
