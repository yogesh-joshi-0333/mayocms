import { describe, expect, it } from 'vitest';
import { compareSemver } from '../../src/server/services/marketplace/marketplace-service.js';

describe('compareSemver pre-release handling', () => {
  it('ranks a release above its pre-releases', () => {
    expect(compareSemver('1.0.0-rc.1', '1.0.0')).toBe(-1);
    expect(compareSemver('1.0.0', '1.0.0-rc.1')).toBe(1);
    expect(compareSemver('1.0.0-beta', '1.0.0')).toBe(-1);
  });

  it('orders pre-release identifiers by semver rules', () => {
    const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    for (let i = 0; i < ordered.length - 1; i++) {
      expect(compareSemver(ordered[i]!, ordered[i + 1]!)).toBe(-1);
      expect(compareSemver(ordered[i + 1]!, ordered[i]!)).toBe(1);
    }
  });

  it('keeps plain versions, v prefix and build metadata working', () => {
    expect(compareSemver('1.2.10', '1.2.9')).toBe(1);
    expect(compareSemver('v1.2.0', '1.2')).toBe(0);
    expect(compareSemver('1.0.0+build.5', '1.0.0')).toBe(0);
    expect(compareSemver('0.9.0', '1.0.0-rc.1')).toBe(-1);
  });
});
