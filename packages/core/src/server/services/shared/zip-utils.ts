/**
 * @module services/shared/zip-utils.ts
 * @description Secure pure-JS ZIP extraction with magic-byte validation and Zip-Slip protection.
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, normalize, resolve, sep } from 'node:path';
import AdmZip from 'adm-zip';

export class ZipSecurityError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'ZipSecurityError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Verifies ZIP magic bytes (PK\x03\x04).
 */
export function isValidZipBuffer(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

/**
 * Extracts a ZIP archive into `targetDir`, enforcing Zip-Slip protection and
 * automatically unwrapping a single top-level wrapper folder if `manifestFileName`
 * is nested one level deep (e.g., `my-theme/theme.json`).
 */
export function extractPackageZip(
  buffer: Buffer,
  manifestFileName: string,
  resolveTargetDir: (manifestRaw: string) => string
): { targetDir: string; manifestRaw: string } {
  if (!isValidZipBuffer(buffer)) {
    throw new ZipSecurityError('INVALID_ZIP_FILE', 'Uploaded file is not a valid ZIP archive.');
  }

  const zip = new AdmZip(buffer);
  const entries = zip.getEntries().filter((e) => !e.isDirectory);

  if (entries.length === 0) {
    throw new ZipSecurityError('EMPTY_ZIP_ARCHIVE', 'Uploaded ZIP archive is empty.');
  }

  const MAX_ZIP_ENTRIES = 500;
  const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new ZipSecurityError(
      'ZIP_TOO_MANY_ENTRIES',
      `Archive contains too many files (${entries.length} > ${MAX_ZIP_ENTRIES}).`
    );
  }
  let totalUnpackedBytes = 0;
  const entryBuffers = new Map<string, Buffer>();
  for (const e of entries) {
    // Reject Unix symlink entries (POSIX S_IFLNK = 0o120000 in upper 16 bits of external attr)
    const unixMode = (e.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new ZipSecurityError(
        'ZIP_SYMLINK_REJECTED',
        `Symlink entries are not permitted in uploaded archives ('${e.entryName}').`
      );
    }
    const buf = e.getData();
    totalUnpackedBytes += buf.length;
    if (totalUnpackedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new ZipSecurityError(
        'ZIP_BOMB_DETECTED',
        'Archive uncompressed size exceeds the 50 MB safety limit.'
      );
    }
    entryBuffers.set(e.entryName, buf);
  }

  // Locate manifest at root or inside a single top-level directory
  let prefixToStrip = '';
  let manifestEntry = entries.find((e) => e.entryName === manifestFileName);

  if (!manifestEntry) {
    const nested = entries.find((e) => {
      const parts = e.entryName.split('/').filter(Boolean);
      return parts.length === 2 && parts[1] === manifestFileName;
    });
    if (nested) {
      prefixToStrip = `${nested.entryName.split('/')[0]}/`;
      manifestEntry = nested;
    }
  }

  if (!manifestEntry) {
    throw new ZipSecurityError(
      'MANIFEST_NOT_FOUND',
      `Archive must contain '${manifestFileName}' at root or inside a single top-level folder.`
    );
  }

  const manifestRaw = manifestEntry.getData().toString('utf8');
  const targetDir = resolve(resolveTargetDir(manifestRaw));

  if (existsSync(targetDir)) {
    rmSync(targetDir, { recursive: true, force: true });
  }
  mkdirSync(targetDir, { recursive: true });

  try {
    for (const entry of entries) {
      let relPath = entry.entryName;
      if (prefixToStrip && relPath.startsWith(prefixToStrip)) {
        relPath = relPath.slice(prefixToStrip.length);
      }
      if (!relPath || relPath.startsWith('__MACOSX')) continue;

      if (relPath.startsWith('/') || relPath.startsWith('\\') || relPath.split(/[/\\]/).includes('..')) {
        throw new ZipSecurityError(
          'ZIP_SLIP_DETECTED',
          `Unsafe archive path detected: '${entry.entryName}'.`
        );
      }
      const safeRel = normalize(relPath);
      const destPath = resolve(targetDir, safeRel);

      // Strict Zip-Slip check
      if (!destPath.startsWith(targetDir + sep) && destPath !== targetDir) {
        throw new ZipSecurityError(
          'ZIP_SLIP_DETECTED',
          `Unsafe path detected in archive: ${entry.entryName}`
        );
      }

      mkdirSync(dirname(destPath), { recursive: true });
      writeFileSync(destPath, entryBuffers.get(entry.entryName) ?? entry.getData());
    }
  } catch (err) {
    rmSync(targetDir, { recursive: true, force: true });
    throw err;
  }

  return { targetDir, manifestRaw };
}
