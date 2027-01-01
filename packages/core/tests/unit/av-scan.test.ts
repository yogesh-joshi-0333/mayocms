import { describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findScanner, requireAvScanner, scanBuffer } from '../../src/server/services/media/av-scan.js';

// Fake scanners are shell scripts, so these run on POSIX only (the logic itself is OS neutral).
const posix = process.platform !== 'win32';

function fake(exit: number): string {
  const f = join(mkdtempSync(join(tmpdir(), 'mayo-fakeav-')), 'scanner.sh');
  writeFileSync(f, `#!/bin/sh\nexit ${exit}\n`);
  chmodSync(f, 0o755);
  return f;
}

describe('optional antivirus scan (W13)', () => {
  it('skips silently when no scanner exists', async () => {
    expect(findScanner({ PATH: '/nonexistent-dir' })).toBeNull();
    expect(await scanBuffer(Buffer.from('x'), { PATH: '/nonexistent-dir' })).toBe('skipped');
  });
  it('ignores a relative or missing AV_SCANNER_PATH', async () => {
    expect(findScanner({ AV_SCANNER_PATH: 'clamscan' })).toBeNull();
    expect(findScanner({ AV_SCANNER_PATH: '/nonexistent/clamscan' })).toBeNull();
  });
  it.skipIf(!posix)('maps exit codes: 0 clean, 1 infected, 2 skipped', async () => {
    expect(await scanBuffer(Buffer.from('x'), { AV_SCANNER_PATH: fake(0) })).toBe('clean');
    expect(await scanBuffer(Buffer.from('x'), { AV_SCANNER_PATH: fake(1) })).toBe('infected');
    expect(await scanBuffer(Buffer.from('x'), { AV_SCANNER_PATH: fake(2) })).toBe('skipped');
  });
});

describe('scanner fallback', () => {
  function scannerDir(scripts: Record<string, number>): string {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-fakeav-'));
    for (const [name, exit] of Object.entries(scripts)) {
      const f = join(dir, name);
      writeFileSync(f, `#!/bin/sh\nexit ${exit}\n`);
      chmodSync(f, 0o755);
    }
    return dir;
  }
  it.skipIf(!posix)('falls back to clamscan when clamdscan itself fails', async () => {
    const infected = scannerDir({ clamdscan: 2, clamscan: 1 });
    expect(await scanBuffer(Buffer.from('x'), { PATH: infected })).toBe('infected');
    const clean = scannerDir({ clamdscan: 2, clamscan: 0 });
    expect(await scanBuffer(Buffer.from('x'), { PATH: clean })).toBe('clean');
    const bothDown = scannerDir({ clamdscan: 2, clamscan: 2 });
    expect(await scanBuffer(Buffer.from('x'), { PATH: bothDown })).toBe('skipped');
  });
  it.skipIf(!posix)('does not second-guess a clean or infected answer', async () => {
    const dir = scannerDir({ clamdscan: 0, clamscan: 1 });
    expect(await scanBuffer(Buffer.from('x'), { PATH: dir })).toBe('clean');
  });
});

describe('requireAvScanner spelling', () => {
  it('accepts case and space variants of the documented values', () => {
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: 'TRUE' })).toBe(true);
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: ' true ' })).toBe(true);
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: '1' })).toBe(true);
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: 'false' })).toBe(false);
    expect(requireAvScanner({})).toBe(false);
  });
});
