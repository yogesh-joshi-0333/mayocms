/**
 * @module services/media/media-service.ts
 * @description Media processing pipeline using Sharp and magic-byte MIME inspection.
 * Converts uploaded images into optimized WebP assets + 3 responsive variants.
 *
 * Related: TASK-403, TASK-404, Rule 4 (Security by Design)
 */

import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { and, desc, eq, inArray, like, or, sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import { withImageSlot } from './image-slots.js';
import { getEnvConfig } from '../../config/env.js';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { mediaAssets } from '../../db/schema.js';
import { getStorageProvider, mediaPublicUrl, type StorageProvider } from './storage-provider.js';
import { assertFolderExists } from './media-folders.js';
import { findMediaReferrers } from './media-usage.js';
import { scanBuffer } from './av-scan.js';
import { checkDeclaredUpload, findPdfActions, looksLikeSvg, pdfHasTrailingData } from './upload-validator.js';
import { checkAudioFileName, checkDeclaredAudioType, sniffAudio, validateAudio } from './audio-validator.js';

export type AllowedMimeType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/gif'
  | 'image/avif'
  | 'application/pdf';

export interface MediaFocalPoint {
  x: number;
  y: number;
}

export interface MediaAssetVariants {
  thumbnail?: string;
  medium?: string;
  large?: string;
  /** The file as uploaded (images only), kept for re-processing and downloads. */
  original?: string;
  focalPoint?: MediaFocalPoint | null;
  /** Marked "decorative": it needs no description, so it is never listed as missing alt text and renders alt="". */
  decorative?: boolean;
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
  focalPoint?: MediaFocalPoint | null;
  decorative: boolean;
  uploadedBy: string;
  /** media_folders.id, or null at the top level. */
  folderId: string | null;
  createdAt: string;
}

export class MediaError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(code: string, message: string, httpStatus: number = 400, details?: unknown) {
    super(message);
    this.details = details;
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

  // AVIF: ISO-BMFF box "ftyp" with the brand "avif" or "avis" (an image sequence)
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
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
    url: mediaPublicUrl(row.fileName),
    variants,
    focalPoint: variants.focalPoint ?? null,
    decorative: variants.decorative === true,
    uploadedBy: row.uploadedBy,
    folderId: row.folderId ?? null,
    createdAt: row.createdAt,
  };
}

/**
 * The same picture in the same format without EXIF/XMP/ICC metadata. GIF and WebP are
 * re-encoded with every frame (`animated`), so comment extensions and bytes appended
 * after the image (a polyglot payload) do not survive into the public original either.
 */
async function withoutMetadata(buffer: Buffer, mime: string, opts: { limitInputPixels: number }): Promise<Buffer> {
  try {
    if (mime === 'image/gif') return await sharp(buffer, { ...opts, animated: true }).gif().toBuffer();
    if (mime === 'image/webp') return await sharp(buffer, { ...opts, animated: true }).webp({ quality: 95 }).toBuffer();
    const image = sharp(buffer, opts).rotate();
    if (mime === 'image/jpeg') return await image.jpeg({ quality: 95 }).toBuffer();
    if (mime === 'image/png') return await image.png().toBuffer();
    if (mime === 'image/avif') return await image.avif({ quality: 80 }).toBuffer();
  } catch {
    throw new MediaError('INVALID_IMAGE', 'The image file is damaged or could not be read.', 400);
  }
  return buffer;
}

/**
 * Processes an uploaded file buffer, generates WebP variants for images, and persists metadata.
 */
/** Runs the antivirus check; with MEDIA_REQUIRE_AV=1 an unavailable or failing scanner refuses the upload (503). */
async function scanOrRefuse(buffer: Buffer): Promise<void> {
  const result = await scanBuffer(buffer);
  if (result === 'infected') throw new MediaError('INFECTED_FILE', 'The antivirus scanner on this server flagged the file.', 400);
  if (result === 'skipped' && process.env['MEDIA_REQUIRE_AV'] === '1') {
    throw new MediaError('AV_UNAVAILABLE', 'Uploads are refused because MEDIA_REQUIRE_AV is on and no working antivirus scanner is available.', 503);
  }
}

export async function processAndStoreMedia(
  db: MayoDB,
  params: {
    buffer: Buffer;
    originalName: string;
    altText?: string;
    uploadedBy: string;
    uploadsDir: string;
    storage?: StorageProvider;
    /** Put the file in this folder (must exist). */
    folderId?: string | null;
    /** The type the client declared (multipart part type or Content-Type); audio must match its content. */
    declaredMime?: string;
  }
): Promise<MediaAssetDTO> {
  if (params.folderId) await assertFolderExists(db, params.folderId);
  const detectedMime = detectMimeFromMagicBytes(params.buffer);
  if (!detectedMime && sniffAudio(params.buffer)) {
    return storeAudio(db, params);
  }
  if (!detectedMime) {
    if (looksLikeSvg(params.buffer)) {
      throw new MediaError(
        'INVALID_FILE_TYPE',
        'SVG files are not accepted: an SVG can carry script. Upload a PNG, JPEG, WebP, GIF or AVIF picture instead.',
        400
      );
    }
    throw new MediaError(
      'INVALID_FILE_TYPE',
      'Unsupported or invalid file format. Allowed types: JPEG, PNG, WebP, GIF, AVIF, PDF, MP3, M4A.',
      400
    );
  }
  const mismatch = checkDeclaredUpload(params.originalName, params.declaredMime, detectedMime);
  if (mismatch) throw new MediaError('UNSUPPORTED_MEDIA_TYPE', `Upload refused: ${mismatch}.`, 415);
  if (detectedMime === 'application/pdf' && process.env['MAYO_ALLOW_PDF_ACTIONS'] !== '1') {
    const actions = findPdfActions(params.buffer);
    if (actions.length) {
      throw new MediaError('INVALID_FILE_TYPE', `PDF refused: it contains active content (${actions.map((a) => '/' + a).join(', ')}).`, 400);
    }
    if (pdfHasTrailingData(params.buffer)) {
      throw new MediaError('INVALID_FILE_TYPE', 'PDF refused: it has data after its end marker (%%EOF) or no end marker.', 400);
    }
  }
  await scanOrRefuse(params.buffer);
  const imageLimit = getEnvConfig().MAX_UPLOAD_SIZE_MB * 1024 * 1024;
  if (params.buffer.length > imageLimit) {
    throw new MediaError('FILE_TOO_LARGE', `The file is larger than ${getEnvConfig().MAX_UPLOAD_SIZE_MB} MB.`, 413);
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
          folderId: params.folderId ?? null,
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

    // A file can pass the magic-byte check and still be undecodable; report that as bad input, not a 500.
    const mainOut = await withImageSlot(() => sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 1920, withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer({ resolveWithObject: true })
      .catch(() => {
        throw new MediaError('INVALID_IMAGE', 'The image file is damaged or could not be read.', 400);
      }));
    await storage.putObject(mainFileName, mainOut.data, 'image/webp');
    uploadedKeys.push(mainFileName);

    const thumbBuf = await withImageSlot(() => sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 300, height: 300, fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer());
    const thumbUrl = await storage.putObject(thumbFileName, thumbBuf, 'image/webp');
    uploadedKeys.push(thumbFileName);

    const medBuf = await withImageSlot(() => sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 800, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer());
    const medUrl = await storage.putObject(medFileName, medBuf, 'image/webp');
    uploadedKeys.push(medFileName);

    const largeBuf = await withImageSlot(() => sharp(params.buffer, sharpOpts)
      .rotate()
      .resize({ width: 1400, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer());
    const largeUrl = await storage.putObject(largeFileName, largeBuf, 'image/webp');
    uploadedKeys.push(largeFileName);

    const originalExt = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' }[detectedMime];
    const originalFileName = `${relDir}/${id}-original.${originalExt}`;
    // The original is a public file: re-encode it in its own format so camera data (EXIF, above all the GPS position)
    // is not published with it. The picture is turned upright first, since the orientation tag goes with the metadata.
    const originalData = await withImageSlot(() => withoutMetadata(params.buffer, detectedMime, sharpOpts));
    const originalUrl = await storage.putObject(originalFileName, originalData, detectedMime);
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
          folderId: params.folderId ?? null,
        createdAt: nowIso,
      }));

    const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
    return toMediaDTO(row);
  } catch (err) {
    await cleanupUploaded();
    throw err;
  }
}

/**
 * W13: an MP3 or MP4/M4A audio file, stored as is (no transcoding) under a random server-made name after a full content
 * check (see audio-validator.ts). The upload name and the declared type must fit the content.
 */
async function storeAudio(
  db: MayoDB,
  params: { buffer: Buffer; originalName: string; altText?: string; uploadedBy: string; uploadsDir: string; storage?: StorageProvider; declaredMime?: string; folderId?: string | null }
): Promise<MediaAssetDTO> {
  const limitMb = getEnvConfig().MAX_AUDIO_UPLOAD_SIZE_MB;
  if (params.buffer.length > limitMb * 1024 * 1024) {
    throw new MediaError('FILE_TOO_LARGE', `The audio file is larger than ${limitMb} MB.`, 413);
  }
  const check = validateAudio(params.buffer);
  if (!check.ok) throw new MediaError('INVALID_AUDIO', `Not a valid MP3 or M4A audio file: ${check.reason}.`, 400);
  const nameProblem = checkAudioFileName(params.originalName, check.mime) ?? checkDeclaredAudioType(params.declaredMime, check.mime);
  if (nameProblem) throw new MediaError('INVALID_AUDIO', `Audio upload refused: ${nameProblem}.`, 400);
  await scanOrRefuse(params.buffer);

  const now = new Date();
  const relDir = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const storage = params.storage ?? getStorageProvider(params.uploadsDir);
  const id = randomUUID();
  const fileName = `${relDir}/${id}.${check.ext}`;
  await storage.putObject(fileName, params.buffer, check.mime);
  try {
    await execRun(db.insert(mediaAssets).values({
      id,
      fileName,
      originalName: params.originalName,
      mimeType: check.mime,
      fileSize: params.buffer.length,
      width: null,
      height: null,
      altText: params.altText ?? null,
      variantsJson: JSON.stringify({}),
      uploadedBy: params.uploadedBy,
          folderId: params.folderId ?? null,
      createdAt: now.toISOString(),
    }));
  } catch (err) {
    await storage.deleteObject(fileName).catch(() => undefined);
    throw err;
  }
  const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return toMediaDTO(row);
}

/** Pictures not marked decorative (the flag lives in variants_json, so no migration is needed). */
const NOT_DECORATIVE = sql`coalesce(${mediaAssets.variantsJson}, '') NOT LIKE '%"decorative":true%'`;

export async function listMediaAssets(
  db: MayoDB,
  options: {
    search?: string;
    page?: number;
    limit?: number;
    /** image | pdf | audio, or an exact mime type. */
    type?: string;
    uploadedBy?: string;
    /** ISO date (inclusive). */
    from?: string;
    to?: string;
    /** Images with no alt text. */
    missingAlt?: boolean;
    /** A folder id, or 'root' for files not in any folder. */
    folder?: string;
  } = {}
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
  if (options.type) {
    const t = options.type.toLowerCase();
    const cond = ['image', 'audio', 'pdf'].includes(t)
      ? t === 'pdf' ? eq(mediaAssets.mimeType, 'application/pdf') : like(mediaAssets.mimeType, `${t}/%`)
      : eq(mediaAssets.mimeType, t);
    conditions.push(cond);
  }
  if (options.uploadedBy) conditions.push(eq(mediaAssets.uploadedBy, options.uploadedBy));
  if (options.folder) conditions.push(options.folder === 'root' ? sql`${mediaAssets.folderId} IS NULL` : eq(mediaAssets.folderId, options.folder));
  if (options.from) conditions.push(sql`${mediaAssets.createdAt} >= ${options.from}`);
  if (options.to) conditions.push(sql`${mediaAssets.createdAt} <= ${options.to.length <= 10 ? `${options.to} 23:59:59` : options.to}`);
  if (options.missingAlt) {
    const cond = and(like(mediaAssets.mimeType, 'image/%'), or(sql`${mediaAssets.altText} IS NULL`, eq(mediaAssets.altText, '')), NOT_DECORATIVE);
    if (cond) conditions.push(cond);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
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

/** Counts and bytes per kind, plus how many images still lack alt text (GET /media/stats). */
export async function getMediaStats(db: MayoDB): Promise<{
  total: number;
  totalBytes: number;
  byType: Record<'image' | 'pdf' | 'audio' | 'other', { count: number; bytes: number }>;
  missingAlt: number;
}> {
  const rows = await execAll(db
    .select({ mime: mediaAssets.mimeType, count: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${mediaAssets.fileSize}), 0)` })
    .from(mediaAssets)
    .groupBy(mediaAssets.mimeType));
  const byType = {
    image: { count: 0, bytes: 0 },
    pdf: { count: 0, bytes: 0 },
    audio: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
  };
  let total = 0;
  let totalBytes = 0;
  for (const r of rows) {
    const kind = r.mime.startsWith('image/') ? 'image' : r.mime === 'application/pdf' ? 'pdf' : r.mime.startsWith('audio/') ? 'audio' : 'other';
    byType[kind].count += Number(r.count);
    byType[kind].bytes += Number(r.bytes);
    total += Number(r.count);
    totalBytes += Number(r.bytes);
  }
  const alt = await execGet(db
    .select({ count: sql<number>`count(*)` })
    .from(mediaAssets)
    .where(and(like(mediaAssets.mimeType, 'image/%'), or(sql`${mediaAssets.altText} IS NULL`, eq(mediaAssets.altText, '')), NOT_DECORATIVE)));
  return { total, totalBytes, byType, missingAlt: Number(alt?.count ?? 0) };
}

export async function updateMediaAltText(
  db: MayoDB,
  id: string,
  altText: string
): Promise<MediaAssetDTO> {
  return updateMediaMetadata(db, id, { altText });
}

export async function updateMediaMetadata(
  db: MayoDB,
  id: string,
  patch: { altText?: string; focalPoint?: MediaFocalPoint | null; decorative?: boolean },
  /** When set, only this user's own uploads may be changed. */
  ownerId?: string
): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (ownerId !== undefined && existing.uploadedBy !== ownerId) {
    throw new MediaError('MEDIA_FORBIDDEN', 'You can only edit media you uploaded.', 403);
  }

  let variants: MediaAssetVariants = {};
  if (existing.variantsJson) {
    try {
      variants = JSON.parse(existing.variantsJson) as MediaAssetVariants;
    } catch {
      variants = {};
    }
  }
  if (patch.focalPoint !== undefined) {
    variants.focalPoint = patch.focalPoint;
  }
  if (patch.decorative !== undefined) {
    if (patch.decorative) variants.decorative = true;
    else delete variants.decorative;
  }

  await execRun(
    db
      .update(mediaAssets)
      .set({
        // A decorative picture has an empty description on purpose.
        ...(patch.altText !== undefined ? { altText: patch.altText } : patch.decorative ? { altText: '' } : {}),
        ...(patch.focalPoint !== undefined || patch.decorative !== undefined ? { variantsJson: JSON.stringify(variants) } : {}),
      })
      .where(eq(mediaAssets.id, id))
  );
  const updated = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return toMediaDTO(updated);
}

export async function cropMediaAsset(
  db: MayoDB,
  id: string,
  crop: { x: number; y: number; width: number; height: number },
  uploadedBy: string,
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir)
): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (!existing.mimeType.startsWith('image/')) {
    throw new MediaError('INVALID_MEDIA_TYPE', 'Only image assets can be cropped.', 400);
  }
  if (!storage.getObject) {
    throw new MediaError('STORAGE_UNSUPPORTED', 'Storage provider does not support reading objects for crop.', 501);
  }

  const variants = existing.variantsJson ? (JSON.parse(existing.variantsJson) as MediaAssetVariants) : {};
  const dir = posix.dirname(existing.fileName);
  const sourceKey = variants.original
    ? `${dir}/${posix.basename(new URL(variants.original, 'http://local').pathname)}`
    : existing.fileName;

  const sourceBuffer = await storage.getObject(sourceKey);
  const meta = await sharp(sourceBuffer, { limitInputPixels: 40_000_000 }).rotate().metadata();
  const imgW = meta.width ?? existing.width ?? 0;
  const imgH = meta.height ?? existing.height ?? 0;
  if (imgW <= 0 || imgH <= 0) {
    throw new MediaError('INVALID_IMAGE', 'Could not determine source image dimensions.', 400);
  }

  const left = Math.max(0, Math.min(imgW - 1, Math.round(crop.x * imgW)));
  const top = Math.max(0, Math.min(imgH - 1, Math.round(crop.y * imgH)));
  const width = Math.max(1, Math.min(imgW - left, Math.round(crop.width * imgW)));
  const height = Math.max(1, Math.min(imgH - top, Math.round(crop.height * imgH)));

  const cropped = await sharp(sourceBuffer, { limitInputPixels: 40_000_000 })
    .rotate()
    .extract({ left, top, width, height })
    .webp({ quality: 95 })
    .toBuffer();
  if (cropped.length > getEnvConfig().MAX_UPLOAD_SIZE_MB * 1024 * 1024) {
    throw new MediaError('FILE_TOO_LARGE', 'Cropped image exceeds the maximum upload size.', 413);
  }

  const baseName = existing.originalName.replace(/\.[^.]+$/, '') || 'image';
  return processAndStoreMedia(db, {
    buffer: cropped,
    originalName: `${baseName}-crop.webp`,
    altText: existing.altText ?? undefined,
    uploadedBy,
    uploadsDir,
    storage,
  });
}

/** Sets alt text on the given assets (only `ownerId`'s own when set); returns how many changed. */
export async function bulkUpdateMediaAlt(
  db: MayoDB,
  ids: string[],
  altText: string,
  ownerId?: string
): Promise<number> {
  if (ids.length === 0) return 0;
  const where = and(
    inArray(mediaAssets.id, ids),
    ownerId !== undefined ? eq(mediaAssets.uploadedBy, ownerId) : undefined
  );
  const editable = await execAll(db.select({ id: mediaAssets.id }).from(mediaAssets).where(where));
  if (editable.length === 0) return 0;
  await execRun(db.update(mediaAssets).set({ altText }).where(inArray(mediaAssets.id, editable.map((r) => r.id))));
  return editable.length;
}

export async function bulkDeleteMediaAssets(
  db: MayoDB,
  ids: string[],
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir),
  options: { force?: boolean } = {}
): Promise<number> {
  let deleted = 0;
  for (const id of ids) {
    try {
      await deleteMediaAsset(db, id, uploadsDir, storage, options);
      deleted += 1;
    } catch (err) {
      // In-use files are skipped (not deleted); the caller sees a lower count.
      if (!(err instanceof MediaError && (err.code === 'MEDIA_NOT_FOUND' || err.code === 'MEDIA_IN_USE'))) throw err;
    }
  }
  return deleted;
}

export async function getFocalPointsForUrls(
  db: MayoDB,
  urls: string[]
): Promise<Map<string, MediaFocalPoint>> {
  const result = new Map<string, MediaFocalPoint>();
  // Every stored file is named <id>.<ext> or <id>-<variant>.<ext>, so the URL names its asset.
  const ids = new Set<string>();
  for (const url of urls) {
    const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-[a-z]+)?\.[a-z0-9]+(?:[?#].*)?$/i.exec(url);
    if (m?.[1]) ids.add(m[1].toLowerCase());
  }
  if (ids.size === 0) return result;
  const rows = await execAll(
    db
      .select({ fileName: mediaAssets.fileName, variantsJson: mediaAssets.variantsJson })
      .from(mediaAssets)
      .where(inArray(mediaAssets.id, [...ids]))
  );
  for (const r of rows) {
    if (!r.variantsJson) continue;
    try {
      const v = JSON.parse(r.variantsJson) as MediaAssetVariants;
      if (!v.focalPoint) continue;
      for (const candidate of [mediaPublicUrl(r.fileName), `/uploads/${r.fileName}`, v.thumbnail, v.medium, v.large, v.original]) {
        if (candidate && urls.includes(candidate)) {
          result.set(candidate, v.focalPoint);
        }
      }
    } catch {
      // Ignore malformed variantsJson
    }
  }
  return result;
}

export async function deleteMediaAsset(
  db: MayoDB,
  id: string,
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir),
  options: { force?: boolean } = {}
): Promise<void> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }

  if (!options.force) {
    const referrers = await findMediaReferrers(db, id);
    if (referrers.length > 0) {
      throw new MediaError('MEDIA_IN_USE', 'This file is still used. Remove it from the content first, or delete anyway.', 409, {
        referrers,
      });
    }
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
  // Row first: if it can't be removed, the files must still be there for the asset that remains.
  await execRun(db.delete(mediaAssets).where(eq(mediaAssets.id, id)));
  for (const key of keys) {
    try {
      await storage.deleteObject(key);
    } catch {
      // Keep going: one missing file must not leave the rest behind.
    }
  }
}
