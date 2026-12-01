/**
 * @module services/media/media-service.ts
 * @description Media processing pipeline using Sharp and magic-byte MIME inspection.
 * Converts uploaded images into optimized WebP assets + 3 responsive variants.
 *
 * Related: TASK-403, TASK-404, Rule 4 (Security by Design)
 */

import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { desc, eq, like, or, sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { mediaAssets } from '../../db/schema.js';
import { getStorageProvider, type StorageProvider } from './storage-provider.js';

export type AllowedMimeType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/gif'
  | 'application/pdf';

export interface MediaAssetVariants {
  thumbnail?: string;
  medium?: string;
  large?: string;
  /** The file as uploaded (images only), kept for re-processing and downloads. */
  original?: string;
}

export interface MediaAssetDTO {
  id: string;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  altText: string | null;
  url: string;
  variants: MediaAssetVariants;
  uploadedBy: string;
  createdAt: string;
}

export class MediaError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'MediaError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Inspects buffer magic bytes to determine true file type (never trusts file extension).
 */
export function detectMimeFromMagicBytes(buffer: Buffer): AllowedMimeType | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // GIF: 47 49 46 38 ("GIF8")
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return 'image/gif';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // PDF: "%PDF"
  if (buffer.subarray(0, 4).toString('ascii') === '%PDF') {
    return 'application/pdf';
  }

  return null;
}

function toMediaDTO(row: typeof mediaAssets.$inferSelect): MediaAssetDTO {
  const variants = row.variantsJson
    ? (JSON.parse(row.variantsJson) as MediaAssetVariants)
    : {};

  return {
    id: row.id,
    fileName: row.fileName,
    originalName: row.originalName,
    mimeType: row.mimeType,
    fileSize: row.fileSize,
    width: row.width,
    height: row.height,
    altText: row.altText,
    url: `/uploads/${row.fileName}`,
    variants,
    uploadedBy: row.uploadedBy,
    createdAt: row.createdAt,
  };
}

/**
 * Processes an uploaded file buffer, generates WebP variants for images, and persists metadata.
 */
export async function processAndStoreMedia(
  db: MayoDB,
  params: {
    buffer: Buffer;
    originalName: string;
    altText?: string;
    uploadedBy: string;
    uploadsDir: string;
    storage?: StorageProvider;
  }
): Promise<MediaAssetDTO> {
  const detectedMime = detectMimeFromMagicBytes(params.buffer);
  if (!detectedMime) {
    throw new MediaError(
      'INVALID_FILE_TYPE',
      'Unsupported or invalid file format. Allowed types: JPEG, PNG, WebP, GIF, PDF.',
      400
    );
  }

  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const relDir = `${year}/${month}`;
  const storage = params.storage ?? getStorageProvider(params.uploadsDir);

  const id = randomUUID();
  const nowIso = now.toISOString();
  const uploadedKeys: string[] = [];
  const cleanupUploaded = async () => {
    for (const key of uploadedKeys) {
      try {
        await storage.deleteObject(key);
      } catch {
        // Best-effort cleanup
      }
    }
  };

  try {
    if (detectedMime === 'application/pdf') {
      const fileName = `${relDir}/${id}.pdf`;
      await storage.putObject(fileName, params.buffer, 'application/pdf');
      uploadedKeys.push(fileName);

      await execRun(db.insert(mediaAssets)
        .values({
          id,
          fileName,
          originalName: params.originalName,
          mimeType: 'application/pdf',
          fileSize: params.buffer.length,
          width: null,
          height: null,
          altText: params.altText ?? null,
          variantsJson: JSON.stringify({}),
          uploadedBy: params.uploadedBy,
          createdAt: nowIso,
        }));

      const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
      return toMediaDTO(row);
    }

    // Image pipeline via Sharp -> WebP + 3 responsive variants
    const mainFileName = `${relDir}/${id}.webp`;
    const thumbFileName = `${relDir}/${id}-thumb.webp`;
    const medFileName = `${relDir}/${id}-med.webp`;
    const largeFileName = `${relDir}/${id}-large.webp`;

    const sharpOpts = { limitInputPixels: 40_000_000 }; // ~40 MP limit against pixel bombs

    const mainOut = await sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 1920, withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    await storage.putObject(mainFileName, mainOut.data, 'image/webp');
    uploadedKeys.push(mainFileName);

    const thumbBuf = await sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 300, height: 300, fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer();
    const thumbUrl = await storage.putObject(thumbFileName, thumbBuf, 'image/webp');
    uploadedKeys.push(thumbFileName);

    const medBuf = await sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 800, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    const medUrl = await storage.putObject(medFileName, medBuf, 'image/webp');
    uploadedKeys.push(medFileName);

    const largeBuf = await sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 1400, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer();
    const largeUrl = await storage.putObject(largeFileName, largeBuf, 'image/webp');
    uploadedKeys.push(largeFileName);

    const originalExt = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[detectedMime];
    const originalFileName = `${relDir}/${id}-original.${originalExt}`;
    const originalUrl = await storage.putObject(originalFileName, params.buffer, detectedMime);
    uploadedKeys.push(originalFileName);

    const variants: MediaAssetVariants = {
      thumbnail: thumbUrl,
      medium: medUrl,
      large: largeUrl,
      original: originalUrl,
    };

    await execRun(db.insert(mediaAssets)
      .values({
        id,
        fileName: mainFileName,
        originalName: params.originalName,
        mimeType: 'image/webp',
        fileSize: mainOut.info.size,
        width: mainOut.info.width,
        height: mainOut.info.height,
        altText: params.altText ?? null,
        variantsJson: JSON.stringify(variants),
        uploadedBy: params.uploadedBy,
        createdAt: nowIso,
      }));

    const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
    return toMediaDTO(row);
  } catch (err) {
    await cleanupUploaded();
    throw err;
  }
}

export async function listMediaAssets(
  db: MayoDB,
  options: { search?: string; page?: number; limit?: number } = {}
): Promise<{ items: MediaAssetDTO[]; pagination: { total: number; page: number; limit: number; totalPages: number } }> {
  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(100, Math.max(1, options.limit ?? 24));
  const search = options.search?.trim() ?? '';

  const conditions: SQL[] = [];
  if (search) {
    const pattern = `%${search}%`;
    const cond = or(like(mediaAssets.originalName, pattern), like(mediaAssets.altText, pattern));
    if (cond) conditions.push(cond);
  }

  const whereClause = conditions.length > 0 ? conditions[0] : undefined;
  const countRow = await execGet(db
    .select({ count: sql<number>`count(*)` })
    .from(mediaAssets)
    .where(whereClause));
  const total = Number(countRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;

  const rows = await execAll(db
    .select()
    .from(mediaAssets)
    .where(whereClause)
    .orderBy(desc(mediaAssets.createdAt))
    .limit(limit)
    .offset(offset));

  return {
    items: rows.map(toMediaDTO),
    pagination: { total, page, limit, totalPages },
  };
}

export async function updateMediaAltText(
  db: MayoDB,
  id: string,
  altText: string
): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }

  await execRun(db.update(mediaAssets).set({ altText }).where(eq(mediaAssets.id, id)));
  const updated = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return toMediaDTO(updated);
}

export async function deleteMediaAsset(
  db: MayoDB,
  id: string,
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir)
): Promise<void> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }

  // Keys live next to the main file: <dir>/<id>.webp, <id>-thumb.webp, … and <id>-original.<ext>.
  // Derived from the stored key (not the URL), so this works for local disk and S3 alike.
  const dir = posix.dirname(existing.fileName);
  const keys = [existing.fileName];
  if (existing.variantsJson) {
    const variants = JSON.parse(existing.variantsJson) as MediaAssetVariants;
    for (const url of [variants.thumbnail, variants.medium, variants.large, variants.original]) {
      if (url) keys.push(`${dir}/${posix.basename(new URL(url, 'http://local').pathname)}`);
    }
  }
  for (const key of keys) {
    try {
      await storage.deleteObject(key);
    } catch {
      // Keep going: one missing file must not leave the rest behind.
    }
  }

  await execRun(db.delete(mediaAssets).where(eq(mediaAssets.id, id)));
}
