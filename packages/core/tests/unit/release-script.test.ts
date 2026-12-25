import { describe, it, expect } from 'vitest';
// @ts-expect-error -- plain JS release script at the repo root, no type declarations
import { assertNewerVersion, compareVersions, nextChangelog } from '../../../../scripts/release.mjs';

describe('item 18: release script', () => {
  it('orders semver versions, including pre-releases', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1);
    expect(compareVersions('0.10.0', '0.9.0')).toBe(1);
  });

  it('only accepts a valid, newer version', () => {
    expect(() => assertNewerVersion('0.1.0', '0.2.0')).not.toThrow();
    expect(() => assertNewerVersion('0.1.0', '0.1.0')).toThrow(/greater/);
    expect(() => assertNewerVersion('0.2.0', '0.1.5')).toThrow(/greater/);
    expect(() => assertNewerVersion('0.1.0', 'v0.2')).toThrow(/valid version/);
  });

  it('dates the Unreleased section and opens a new one', () => {
    const before = '# Changelog\n\n## [Unreleased]\n\n### Added\n- Two-factor login\n';
    const after = nextChangelog(before, '0.2.0', '2026-12-01');
    expect(after).toBe('# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-12-01\n\n### Added\n- Two-factor login\n');
    expect(() => nextChangelog(after, '0.2.0', '2026-12-02')).toThrow(/already has a section/);
    expect(() => nextChangelog('# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n- old\n', '0.2.0', '2026-12-01')).toThrow(/no entries/);
    expect(() => nextChangelog('# Changelog\n', '0.2.0', '2026-12-01')).toThrow(/Unreleased/);
  });
});
