import { describe, it, expect } from 'vitest';
// @ts-expect-error -- plain JS release script at the repo root, no type declarations
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertNewerVersion,
  compareVersions,
  nextChangelog,
  releasePreflight,
  restoreReleaseFiles,
} from '../../../../scripts/release.mjs';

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

  it('orders pre-release identifiers by semver rules, not alphabetically', () => {
    // The semver.org precedence chain.
    const chain = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
    ];
    for (let i = 0; i + 1 < chain.length; i++) {
      expect(compareVersions(chain[i], chain[i + 1])).toBe(-1);
      expect(compareVersions(chain[i + 1], chain[i])).toBe(1);
    }
    expect(compareVersions('1.0.0-rc.2', '1.0.0-rc.10')).toBe(-1);
  });

  it('refuses versions that are not strict semver', () => {
    for (const bad of ['01.2.3', '1.02.3', '1.0.0-rc..1', '1.0.0-01', '1.0.0-', '1.0.0-rc_1']) {
      expect(() => assertNewerVersion('0.1.0', bad), bad).toThrow(/valid version/);
    }
  });

  it('preflight refuses anything that would half-cut a release', () => {
    const ok = {
      branch: 'main',
      dirty: false,
      existingTag: '',
      coreVersion: '0.1.0',
      createMayoVersion: '0.1.0',
      version: '0.2.0',
    };
    expect(() => releasePreflight(ok)).not.toThrow();
    expect(() => releasePreflight({ ...ok, branch: 'batch/x' })).toThrow(/main branch/);
    expect(() => releasePreflight({ ...ok, dirty: true })).toThrow(/not clean/);
    expect(() => releasePreflight({ ...ok, existingTag: 'v0.2.0' })).toThrow(/already exists/);
    expect(() => releasePreflight({ ...ok, createMayoVersion: '0.0.9' })).toThrow(/do not match/);
  });

  it('dates the Unreleased section and opens a new one', () => {
    const before = '# Changelog\n\n## [Unreleased]\n\n### Added\n- Two-factor login\n';
    const after = nextChangelog(before, '0.2.0', '2026-12-01');
    expect(after).toBe('# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-12-01\n\n### Added\n- Two-factor login\n');
    expect(() => nextChangelog(after, '0.2.0', '2026-12-02')).toThrow(/already has a section/);
    expect(() => nextChangelog('# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n- old\n', '0.2.0', '2026-12-01')).toThrow(/no entries/);
    expect(() => nextChangelog('# Changelog\n', '0.2.0', '2026-12-01')).toThrow(/Unreleased/);
  });

  it('rollback restores staged release files from HEAD, index included', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-release-rollback-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    try {
      git('init', '-q');
      // Windows runners set core.autocrlf=true globally, which would turn 'old\n' into 'old\r\n' on checkout.
      git('config', 'core.autocrlf', 'false');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test');
      writeFileSync(join(dir, 'CHANGELOG.md'), 'old\n');
      git('add', 'CHANGELOG.md');
      git('commit', '-qm', 'init');
      writeFileSync(join(dir, 'CHANGELOG.md'), 'new\n');
      git('add', 'CHANGELOG.md');
      restoreReleaseFiles(['CHANGELOG.md'], dir);
      expect(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')).toBe('old\n');
      expect(git('status', '--porcelain')).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
