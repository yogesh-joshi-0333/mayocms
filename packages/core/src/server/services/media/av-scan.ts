/**
 * @module services/media/av-scan.ts
 * @description Optional antivirus check for audio uploads (W13). Uses `clamdscan` or `clamscan` when the host has one
 * (on PATH, or the file named by AV_SCANNER_PATH). Without a scanner the check is skipped silently: the strict content
 * check, random file names and `nosniff` still apply. The program is started without a shell, with a timeout, on a
 * private temp file; a scanner that fails or times out never blocks an upload (only a real "infected" answer does).
 */

import { execFile } from 'node:child_process';
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

const SCANNERS = ['clamdscan', 'clamscan'];
const EXTS = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
const TIMEOUT_MS = 30_000;

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** True when uploads must be refused without a working scanner (MEDIA_REQUIRE_AV; 1 and true both mean on). */
export function requireAvScanner(vars: NodeJS.ProcessEnv = process.env): boolean {
  return vars.MEDIA_REQUIRE_AV === '1' || vars.MEDIA_REQUIRE_AV === 'true';
}

/** Absolute path of the scanner to use, or null when the host has none. */
export function findScanner(vars: NodeJS.ProcessEnv = process.env): string | null {
  const forced = vars.AV_SCANNER_PATH?.trim();
  if (forced) return isAbsolute(forced) && isExecutable(forced) ? forced : null;
  for (const dir of (vars['PATH'] ?? '').split(delimiter).filter(Boolean)) {
    for (const name of SCANNERS) {
      for (const ext of EXTS) {
        const full = join(dir, name + ext);
        if (isExecutable(full)) return full;
      }
    }
  }
  return null;
}

/** 'clean' | 'infected' | 'skipped' (no scanner, or the scanner itself failed). */
export async function scanBuffer(buffer: Buffer, vars: NodeJS.ProcessEnv = process.env): Promise<'clean' | 'infected' | 'skipped'> {
  const scanner = findScanner(vars);
  if (!scanner) return 'skipped';
  const dir = mkdtempSync(join(tmpdir(), 'mayo-av-'));
  const file = join(dir, 'upload.bin');
  try {
    writeFileSync(file, buffer, { mode: 0o600 });
    // clamscan/clamdscan: exit 0 = clean, 1 = virus found, 2 = error.
    const code = await new Promise<number | null>((resolve) => {
      execFile(scanner, ['--no-summary', file], { timeout: TIMEOUT_MS, windowsHide: true }, (err) => {
        if (!err) return resolve(0);
        const c = (err as NodeJS.ErrnoException & { code?: unknown }).code;
        resolve(typeof c === 'number' ? c : null);
      });
    });
    return code === 0 ? 'clean' : code === 1 ? 'infected' : 'skipped';
  } catch {
    return 'skipped';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
