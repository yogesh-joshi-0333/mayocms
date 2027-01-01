/**
 * @module services/media/media-migrate.ts
 * @description Copy every media file (main file + variants, trashed files
 * included) from the current storage to another one (task 74,
 * `mayo media:migrate`). The source is never deleted and no database row
 * changes: switching `STORAGE_PROVIDER` afterwards stays the owner's step.
 * Re-running is the resume: an object already on the target with identical
 * bytes is skipped, so an interrupted run just continues where it stopped.
 */

import { posix } from 'node:path';
import { asc } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { mediaAssets } from '../../db/schema.js';
import type { StorageProvider } from './storage-provider.js';
import type { MediaAssetVariants } from './media-service.js';

export interface MediaMigrateReport {
  dryRun: boolean;
  /** Media rows looked at (trashed included: their files still exist). */
  assets: number;
  /** Distinct stored objects those rows name (main files + variants). */
  objects: number;
  /** Objects copied (dry-run: would copy). */
  copied: number;
  /** Objects already on the target with identical bytes. */
  skipped: number;
  /** Objects the source could not read. */
  missing: number;
  /** Objects whose copy or verification failed. */
  failed: number;
  bytesCopied: number;
  /** First few failures, for the operator; counts above are complete. */
  failures: Array<{ key: string; error: string }>;
}

const CONTENT_TYPES: Record<string, string> = {
  webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
};

function contentTypeFor(key: string, fallback: string): string {
  return CONTENT_TYPES[posix.extname(key).slice(1).toLowerCase()] ?? fallback;
}

/**
 * Every storage key one asset names: its main file plus variant files
 * beside it. A variant address whose last segment decodes to a climb out
 * of the asset's folder is named in `refused`, never copied.
 */
function assetKeys(row: typeof mediaAssets.$inferSelect): {
  keys: Array<{ key: string; contentType: string }>;
  refused: string[];
} {
  const dir = posix.dirname(row.fileName);
  const keys = [{ key: row.fileName, contentType: row.mimeType }];
  const refused: string[] = [];
  let variants: MediaAssetVariants = {};
  try {
    variants = row.variantsJson ? (JSON.parse(row.variantsJson) as MediaAssetVariants) : {};
  } catch {
    variants = {};
  }
  for (const url of [variants.thumbnail, variants.medium, variants.large, variants.original]) {
    if (!url) continue;
    // Variant addresses are frozen URLs from upload time; the file itself
    // lives beside the main file under the address's last segment (the same
    // derivation delete/replace use), whatever host the address names. The
    // segment is percent-encoded in the address (`pic%20one-thumb.webp`)
    // but the stored key is not, so decode once — and refuse a segment
    // that decodes to a path (`..%2fsecret.webp`) instead of following it
    // out of the asset's folder.
    let name = posix.basename(new URL(url, 'http://local').pathname);
    try { name = decodeURIComponent(name); } catch { /* a bare % stays literal */ }
    if (!name || name === '.' || name === '..' || /[/\\\u0000-\u001f\u007f]/.test(name)) {
      refused.push(url);
      continue;
    }
    const key = dir === '.' ? name : `${dir}/${name}`;
    keys.push({ key, contentType: contentTypeFor(key, 'application/octet-stream') });
  }
  return { keys, refused };
}

async function targetHasIdentical(target: StorageProvider, key: string, bytes: Buffer): Promise<boolean> {
  if (target.headObject) {
    const head = await target.headObject(key);
    if (!head || head.size !== bytes.length) return false;
  }
  if (!target.getObject) return false;
  try {
    // Same size is not proof: a stale object of the same length must be
    // replaced, not skipped as "already migrated".
    return (await target.getObject(key)).equals(bytes);
  } catch {
    return false;
  }
}

export async function migrateMediaStorage(
  db: MayoDB,
  source: StorageProvider,
  target: StorageProvider,
  options: { dryRun?: boolean } = {}
): Promise<MediaMigrateReport> {
  if (!source.getObject) {
    throw new Error('The current storage cannot be read back, so its files cannot be copied. Nothing was changed.');
  }
  const dryRun = options.dryRun === true;
  const rows = await execAll(db.select().from(mediaAssets).orderBy(asc(mediaAssets.createdAt), asc(mediaAssets.id)));
  const wanted = new Map<string, string>();
  const refused: string[] = [];
  for (const row of rows) {
    const found = assetKeys(row);
    refused.push(...found.refused);
    for (const { key, contentType } of found.keys) {
      if (!wanted.has(key)) wanted.set(key, contentType);
    }
  }
  const report: MediaMigrateReport = {
    dryRun, assets: rows.length, objects: wanted.size,
    copied: 0, skipped: 0, missing: 0, failed: refused.length, bytesCopied: 0,
    failures: refused.slice(0, 20).map((key) => ({
      key,
      error: 'variant address points outside the media file folder, so it was not copied',
    })),
  };
  const noteFailure = (key: string, err: unknown) => {
    if (report.failures.length < 20) {
      report.failures.push({ key, error: err instanceof Error ? err.message : String(err) });
    }
  };
  for (const [key, contentType] of wanted) {
    let bytes: Buffer;
    try {
      bytes = await source.getObject(key);
    } catch (err) {
      report.missing += 1;
      noteFailure(key, err);
      continue;
    }
    try {
      if (await targetHasIdentical(target, key, bytes)) {
        report.skipped += 1;
        continue;
      }
      if (!dryRun) {
        await target.putObject(key, bytes, contentType);
        if (!(await targetHasIdentical(target, key, bytes))) {
          throw new Error('the copy on the new storage does not match the original');
        }
      }
      report.copied += 1;
      report.bytesCopied += bytes.length;
    } catch (err) {
      report.failed += 1;
      noteFailure(key, err);
    }
  }
  return report;
}
