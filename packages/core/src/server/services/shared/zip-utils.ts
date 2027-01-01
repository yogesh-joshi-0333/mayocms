/**
 * @module services/shared/zip-utils.ts
 * @description Secure pure-JS ZIP extraction with magic-byte validation and Zip-Slip protection.
 */

import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, resolve, sep } from 'node:path';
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
 * Hosts without a lasting disk (MAYO_PACKAGES_READONLY=1): an uploaded theme or plugin would be there for one process
 * and gone for the next, so refuse it instead of reporting a success. With MAYO_PACKAGES_STORE=db they are kept in the
 * database (kept-folders.ts), which needs MAYO_SECRET_KEY to sign them.
 */
export function assertPackagesAreKept(kind: 'theme' | 'plugin'): void {
  if (process.env.MAYO_PACKAGES_STORE === 'db') {
    if ((process.env.MAYO_SECRET_KEY ?? '').trim().length >= 32) return;
  } else if (process.env.MAYO_PACKAGES_READONLY !== '1') return;
  throw new ZipSecurityError(
    'PACKAGES_READONLY',
    `Nothing was installed: this host does not keep added files. ${
      kind === 'theme'
        ? 'The themes that come with this site are under Themes. '
        : ''
    }To add your own, set MAYO_SECRET_KEY (at least 32 random characters) in the settings of your host and deploy again.`,
    409
  );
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
  resolveTargetDir: (manifestRaw: string) => string,
  /** Checks the unpacked files before they replace anything; throw to refuse. The installed version then stays as it is. */
  checkStaged?: (stagingDir: string) => void,
  /** Where to keep the replaced version instead of deleting it (for rollback). */
  keepPreviousAt?: (targetDir: string) => string
): { targetDir: string; manifestRaw: string } {
  assertPackagesAreKept(manifestFileName === 'plugin.json' ? 'plugin' : 'theme');
  if (!isValidZipBuffer(buffer)) {
    throw new ZipSecurityError('INVALID_ZIP_FILE', 'Uploaded file is not a valid ZIP archive.');
  }

  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    throw new ZipSecurityError('INVALID_ZIP_FILE', 'The ZIP file is damaged or incomplete. Download or make it again.');
  }
  const entries = zip.getEntries().filter((e) => !e.isDirectory);

  if (entries.length === 0) {
    throw new ZipSecurityError('EMPTY_ZIP_ARCHIVE', 'Uploaded ZIP archive is empty.');
  }

  const MAX_ZIP_ENTRIES = 500;
  const MAX_ENTRY_UNCOMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MB per file
  const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB total
  const MAX_COMPRESSION_RATIO = 100;
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new ZipSecurityError(
      'ZIP_TOO_MANY_ENTRIES',
      `Archive contains too many files (${entries.length} > ${MAX_ZIP_ENTRIES}).`
    );
  }

  // Pre-decompression metadata & symlink checks before allocating entry buffers
  let declaredTotalBytes = 0;
  for (const e of entries) {
    // Reject Unix symlink entries (POSIX S_IFLNK = 0o120000 in upper 16 bits of external attr)
    const unixMode = (e.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new ZipSecurityError(
        'ZIP_SYMLINK_REJECTED',
        `Symlink entries are not permitted in uploaded archives ('${e.entryName}').`
      );
    }

    const declaredSize = e.header.size >>> 0;
    const compressedSize = e.header.compressedSize >>> 0;
    if (declaredSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new ZipSecurityError(
        'ZIP_BOMB_DETECTED',
        `Archive entry '${e.entryName}' exceeds the 25 MB per-file safety limit.`
      );
    }
    if (
      declaredSize > 1024 * 1024 &&
      (compressedSize === 0 || declaredSize / compressedSize > MAX_COMPRESSION_RATIO)
    ) {
      throw new ZipSecurityError(
        'ZIP_BOMB_DETECTED',
        `Suspicious compression ratio detected in archive entry '${e.entryName}'.`
      );
    }
    declaredTotalBytes += declaredSize;
    if (declaredTotalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new ZipSecurityError(
        'ZIP_BOMB_DETECTED',
        'Archive uncompressed size exceeds the 50 MB safety limit.'
      );
    }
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

  const manifestBuf = manifestEntry.getData();
  if (manifestBuf.length > MAX_ENTRY_UNCOMPRESSED_BYTES) {
    throw new ZipSecurityError('ZIP_BOMB_DETECTED', 'Manifest exceeds the 25 MB per-file safety limit.');
  }
  const manifestRaw = manifestBuf.toString('utf8');
  const targetDir = resolve(resolveTargetDir(manifestRaw));

  // Validate all archive paths & duplicates BEFORE touching any existing destination
  const validatedEntries: Array<{ entry: AdmZip.IZipEntry; safeRel: string }> = [];
  const seenPaths = new Set<string>();
  for (const entry of entries) {
    let relPath = entry.entryName;
    if (prefixToStrip && relPath.startsWith(prefixToStrip)) {
      relPath = relPath.slice(prefixToStrip.length);
    }
    if (!relPath || relPath.startsWith('__MACOSX')) continue;

    if (
      relPath.startsWith('/') ||
      relPath.startsWith('\\') ||
      /^[a-zA-Z]:/.test(relPath) ||
      relPath.split(/[/\\]/).includes('..') ||
      // Windows writes these under another name: "a.js::$DATA" is a.js, and "a.js." or "a.js " is a.js.
      relPath.includes(':') ||
      relPath.split(/[/\\]/).some((part) => part !== '.' && /[.\s]$/.test(part))
    ) {
      throw new ZipSecurityError(
        'ZIP_SLIP_DETECTED',
        `Unsafe archive path detected: '${entry.entryName}'.`
      );
    }
    const safeRel = normalize(relPath);
    const destPath = resolve(targetDir, safeRel);
    if (!destPath.startsWith(targetDir + sep) && destPath !== targetDir) {
      throw new ZipSecurityError(
        'ZIP_SLIP_DETECTED',
        `Unsafe path detected in archive: ${entry.entryName}`
      );
    }
    const dedupKey = safeRel.toLowerCase();
    if (seenPaths.has(dedupKey)) {
      throw new ZipSecurityError(
        'ZIP_DUPLICATE_ENTRY',
        `Duplicate archive entry detected: '${safeRel}'.`
      );
    }
    seenPaths.add(dedupKey);
    validatedEntries.push({ entry, safeRel });
  }

  // Decompress and verify actual unpacked byte counts (do not trust ZIP header sizes alone)
  let totalUnpackedBytes = 0;
  const entryBuffers = new Map<string, Buffer>();
  for (const { entry } of validatedEntries) {
    const buf = entry.getData();
    if (buf.length > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new ZipSecurityError(
        'ZIP_BOMB_DETECTED',
        `Archive entry '${entry.entryName}' exceeds the 25 MB per-file safety limit.`
      );
    }
    totalUnpackedBytes += buf.length;
    if (totalUnpackedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new ZipSecurityError(
        'ZIP_BOMB_DETECTED',
        'Archive uncompressed size exceeds the 50 MB safety limit.'
      );
    }
    entryBuffers.set(entry.entryName, buf);
  }

  // Stage extraction into a temporary sibling directory, then atomically swap into targetDir
  const parentDir = dirname(targetDir);
  mkdirSync(parentDir, { recursive: true });
  const stagingDir = mkdtempSync(join(parentDir, '.mayo-stage-'));
  let backupDir: string | null = null;

  try {
    for (const { entry, safeRel } of validatedEntries) {
      const destPath = resolve(stagingDir, safeRel);
      if (!destPath.startsWith(stagingDir + sep) && destPath !== stagingDir) {
        throw new ZipSecurityError(
          'ZIP_SLIP_DETECTED',
          `Unsafe path detected in archive: ${entry.entryName}`
        );
      }
      mkdirSync(dirname(destPath), { recursive: true });
      writeFileSync(destPath, entryBuffers.get(entry.entryName)!);
    }

    checkStaged?.(stagingDir);

    if (existsSync(targetDir)) {
      backupDir = join(parentDir, `.mayo-backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      renameSync(targetDir, backupDir);
    }

    try {
      renameSync(stagingDir, targetDir);
    } catch (swapErr) {
      if (backupDir && existsSync(backupDir) && !existsSync(targetDir)) {
        renameSync(backupDir, targetDir);
      }
      throw swapErr;
    }

    if (backupDir && existsSync(backupDir)) {
      const keep = keepPreviousAt?.(targetDir);
      if (keep) {
        rmSync(keep, { recursive: true, force: true });
        mkdirSync(dirname(keep), { recursive: true });
        renameSync(backupDir, keep);
      } else {
        rmSync(backupDir, { recursive: true, force: true });
      }
    }
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }

  return { targetDir, manifestRaw };
}
