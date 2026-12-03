import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_MARKETPLACE_KEYS,
  getTrustedMarketplaceKeys,
  isOfficialMarketplace,
  OFFICIAL_MARKETPLACE_URL,
} from '../../src/server/services/marketplace/package-signing.js';

// F24 (owner decision 2026-12-03): every theme in Mayo's official marketplace is reviewed and signed.
describe("Mayo's built-in marketplace key", () => {
  it('ships the Mayo publisher key for the official catalog', () => {
    expect(Object.keys(BUILT_IN_MARKETPLACE_KEYS)).toContain('mayo-2026');
    expect(OFFICIAL_MARKETPLACE_URL).toBe('https://mayo.devyogesh.com/api/marketplace/catalog.json');
  });

  it('is trusted (so signatures are required) for the official catalog only', () => {
    expect(getTrustedMarketplaceKeys('', OFFICIAL_MARKETPLACE_URL).has('mayo-2026')).toBe(true);
    // A custom or local catalog keeps its own keys only: hash-only when none are configured.
    expect(getTrustedMarketplaceKeys('', 'http://127.0.0.1:4555/catalog.json').size).toBe(0);
    expect(getTrustedMarketplaceKeys('', 'https://mayo.devyogesh.com.evil.test/api/marketplace/catalog.json').size).toBe(0);
    expect(getTrustedMarketplaceKeys('', 'http://mayo.devyogesh.com/api/marketplace/catalog.json').size).toBe(0);
  });

  it('recognises only the exact official URL', () => {
    expect(isOfficialMarketplace(OFFICIAL_MARKETPLACE_URL)).toBe(true);
    expect(isOfficialMarketplace(`${OFFICIAL_MARKETPLACE_URL}?x=1`)).toBe(true);
    expect(isOfficialMarketplace('https://mayo.devyogesh.com/other.json')).toBe(false);
    expect(isOfficialMarketplace('not a url')).toBe(false);
  });
});
