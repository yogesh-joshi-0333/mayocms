import { describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findScanner, scanBuffer } from '../../src/server/services/media/av-scan.js';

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
