/**
 * @module services/media/media-service.ts
 * @description Media processing pipeline using Sharp and magic-byte MIME inspection.
 * Converts uploaded images into optimized WebP assets + 3 responsive variants.
 *
 * Related: TASK-403, TASK-404, Rule 4 (Security by Design)
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { desc, eq, like, or, sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import type { AstroPressDB } from '../../db/client.js';
import { mediaAssets } from '../../db/schema.js';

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
  db: AstroPressDB,
  params: {
    buffer: Buffer;
    originalName: string;
    altText?: string;
    uploadedBy: string;
    uploadsDir: string;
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
  const targetDir = join(params.uploadsDir, relDir);
  mkdirSync(targetDir, { recursive: true });

  const id = randomUUID();
  const nowIso = now.toISOString();

  if (detectedMime === 'application/pdf') {
    const fileName = `${relDir}/${id}.pdf`;
    writeFileSync(join(params.uploadsDir, fileName), params.buffer);

    db.insert(mediaAssets)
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
      })
      .run();

    const row = db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get()!;
    return toMediaDTO(row);
  }

  // Image pipeline via Sharp -> WebP + 3 responsive variants
  const mainFileName = `${relDir}/${id}.webp`;
  const thumbFileName = `${relDir}/${id}-thumb.webp`;
  const medFileName = `${relDir}/${id}-med.webp`;
  const largeFileName = `${relDir}/${id}-large.webp`;

  const mainInfo = await sharp(params.buffer)
    .rotate()
    .resize({ width: 1920, withoutEnlargement: true })
    .webp({ quality: 85 })
    .toFile(join(params.uploadsDir, mainFileName));

  await sharp(params.buffer)
    .rotate()
    .resize({ width: 300, height: 300, fit: 'cover' })
    .webp({ quality: 80 })
    .toFile(join(params.uploadsDir, thumbFileName));

  await sharp(params.buffer)
    .rotate()
    .resize({ width: 800, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(join(params.uploadsDir, medFileName));

  await sharp(params.buffer)
    .rotate()
    .resize({ width: 1400, withoutEnlargement: true })
    .webp({ quality: 84 })
    .toFile(join(params.uploadsDir, largeFileName));

  const variants: MediaAssetVariants = {
    thumbnail: `/uploads/${thumbFileName}`,
    medium: `/uploads/${medFileName}`,
    large: `/uploads/${largeFileName}`,
  };

  db.insert(mediaAssets)
    .values({
      id,
      fileName: mainFileName,
      originalName: params.originalName,
      mimeType: 'image/webp',
      fileSize: mainInfo.size,
      width: mainInfo.width,
      height: mainInfo.height,
      altText: params.altText ?? null,
      variantsJson: JSON.stringify(variants),
      uploadedBy: params.uploadedBy,
      createdAt: nowIso,
    })
    .run();

  const row = db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get()!;
  return toMediaDTO(row);
}

export function listMediaAssets(
  db: AstroPressDB,
  options: { search?: string; page?: number; limit?: number } = {}
): { items: MediaAssetDTO[]; pagination: { total: number; page: number; limit: number; totalPages: number } } {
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
  const countRow = db
    .select({ count: sql<number>`count(*)` })
    .from(mediaAssets)
    .where(whereClause)
    .get();
  const total = Number(countRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;

  const rows = db
    .select()
    .from(mediaAssets)
    .where(whereClause)
    .orderBy(desc(mediaAssets.createdAt))
    .limit(limit)
    .offset(offset)
    .all();

  return {
    items: rows.map(toMediaDTO),
    pagination: { total, page, limit, totalPages },
  };
}

export function updateMediaAltText(
  db: AstroPressDB,
  id: string,
  altText: string
): MediaAssetDTO {
  const existing = db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get();
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }

  db.update(mediaAssets).set({ altText }).where(eq(mediaAssets.id, id)).run();
  const updated = db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get()!;
  return toMediaDTO(updated);
}

export function deleteMediaAsset(
  db: AstroPressDB,
  id: string,
  uploadsDir: string
): void {
  const existing = db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get();
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }

  const resolvedRoot = resolve(uploadsDir);
  const safeUnlink = (relOrUrl: string) => {
    const rel = relOrUrl.replace(/^\/uploads\//, '');
    const fullPath = resolve(resolvedRoot, rel);
    if (fullPath.startsWith(resolvedRoot) && existsSync(fullPath)) {
      rmSync(fullPath, { force: true });
    }
  };

  safeUnlink(existing.fileName);
  if (existing.variantsJson) {
    const variants = JSON.parse(existing.variantsJson) as MediaAssetVariants;
    if (variants.thumbnail) safeUnlink(variants.thumbnail);
    if (variants.medium) safeUnlink(variants.medium);
    if (variants.large) safeUnlink(variants.large);
  }

  db.delete(mediaAssets).where(eq(mediaAssets.id, id)).run();
}
