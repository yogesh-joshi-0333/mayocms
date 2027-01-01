/**
 * @module services/media/media-service.ts
 * @description Media processing pipeline using Sharp and magic-byte MIME inspection.
 * Converts uploaded images into optimized WebP assets + 3 responsive variants.
 *
 * Related: TASK-403, TASK-404, Rule 4 (Security by Design)
 */

import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { and, asc, desc, eq, inArray, like, lte, or, sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import { withImageSlot } from './image-slots.js';
import { getEnvConfig } from '../../config/env.js';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { mediaAssets, siteSettings } from '../../db/schema.js';
import { getStorageProvider, mediaPublicUrl, type StorageProvider } from './storage-provider.js';
import { assertFolderExists } from './media-folders.js';
import { findMediaReferrers, findUsedMediaIds } from './media-usage.js';
import { scanBuffer, requireAvScanner } from './av-scan.js';
import { checkDeclaredUpload, looksLikeSvg, pdfHasTrailingData, scanPdfActiveContent, findPdfActions } from './upload-validator.js';
import { sanitizeSvg } from './svg-sanitizer.js';
import { checkAudioFileName, checkDeclaredAudioType, sniffAudio, validateAudio } from './audio-validator.js';
import { checkDeclaredVideoType, checkVideoFileName, sniffVideo, validateVideo } from './video-validator.js';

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
  /** Words about the file (tasks 63/66); kept here so no migration is needed, like decorative. */
  title?: string | null;
  caption?: string | null;
  description?: string | null;
  /** sha256 of the uploaded bytes, for duplicate detection. Older files have none. */
  checksum?: string;
  /** 'stored' when the checksum was backfilled from the stored file (task 63), not the upload. */
  checksumSource?: 'stored';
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
  title: string | null;
  caption: string | null;
  description: string | null;
  /** sha256 of the uploaded bytes, or null for files uploaded before checksums were kept. */
  checksum: string | null;
  /** The oldest other asset with the same checksum, or null when this file is not a copy. */
  duplicateOf: string | null;
  uploadedBy: string;
  /** media_folders.id, or null at the top level. */
  folderId: string | null;
  /** When the file was moved to the trash, or null while it is in the library. */
  deletedAt: string | null;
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
    title: variants.title ?? null,
    caption: variants.caption ?? null,
    description: variants.description ?? null,
    checksum: variants.checksum ?? null,
    duplicateOf: null,
    uploadedBy: row.uploadedBy,
    folderId: row.folderId ?? null,
    deletedAt: row.deletedAt ?? null,
    createdAt: row.createdAt,
  };
}

/** Parses variants_json, tolerating damaged rows. */
function parseVariants(row: typeof mediaAssets.$inferSelect): MediaAssetVariants {
  if (!row.variantsJson) return {};
  try {
    return JSON.parse(row.variantsJson) as MediaAssetVariants;
  } catch {
    return {};
  }
}

/**
 * Fills duplicateOf on DTOs: the oldest other asset sharing the checksum.
 * One query for the whole page; the LIKE narrows to candidate rows, then the
 * parsed checksum must match exactly.
 */
async function attachDuplicateOf(db: MayoDB, dtos: MediaAssetDTO[]): Promise<MediaAssetDTO[]> {
  const checksums = [...new Set(dtos.map((d) => d.checksum).filter((c): c is string => !!c))];
  if (checksums.length === 0) return dtos;
  const rows = await execAll(
    db.select().from(mediaAssets).where(or(...checksums.map((c) => like(mediaAssets.variantsJson, `%"checksum":"${c}"%`))))
  );
  // Copies are judged among files in the same place: library copies against
  // library files, trashed copies against trashed files (task 63).
  const byChecksum = new Map<string, Array<{ id: string; createdAt: string; trashed: boolean }>>();
  for (const row of rows) {
    const checksum = parseVariants(row).checksum;
    if (!checksum) continue;
    const list = byChecksum.get(checksum) ?? [];
    list.push({ id: row.id, createdAt: row.createdAt, trashed: Boolean(row.deletedAt) });
    byChecksum.set(checksum, list);
  }
  for (const list of byChecksum.values()) list.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const dto of dtos) {
    if (!dto.checksum) continue;
    const peers = (byChecksum.get(dto.checksum) ?? []).filter((r) => r.trashed === Boolean(dto.deletedAt));
    const oldest = peers.find((r) => r.id !== dto.id);
    // Only a later copy points at the original; the original itself is not a duplicate.
    const self = peers.find((r) => r.id === dto.id);
    dto.duplicateOf = oldest && self && (oldest.createdAt < self.createdAt || (oldest.createdAt === self.createdAt && oldest.id < self.id)) ? oldest.id : null;
  }
  return dtos;
}

/** The media quota in bytes from the media_quota_mb setting, or null for no quota. */
export async function getMediaQuotaBytes(db: MayoDB): Promise<number | null> {
  const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'media_quota_mb')));
  // A plain decimal only: a damaged value like "10abc" must not become a 10 MB cap.
  const mb = row && /^\d+(\.\d+)?$/.test(row.value.trim()) ? Number.parseFloat(row.value) : Number.NaN;
  if (!Number.isFinite(mb) || mb <= 0) return null;
  return Math.floor(mb * 1024 * 1024);
}

async function totalMediaBytes(db: MayoDB): Promise<number> {
  const row = await execGet(db.select({ bytes: sql<number>`coalesce(sum(${mediaAssets.fileSize}), 0)` }).from(mediaAssets));
  return Number(row?.bytes ?? 0);
}

/** Refuses an upload that would take the library over its quota (task 64). Trashed bytes still occupy disk, so they count until purged. */
async function assertWithinQuota(db: MayoDB, incomingBytes: number, replacingBytes = 0): Promise<void> {
  const quota = await getMediaQuotaBytes(db);
  if (quota === null) return;
  const used = await totalMediaBytes(db);
  if (used - replacingBytes + incomingBytes > quota) {
    throw new MediaError('MEDIA_QUOTA_EXCEEDED', 'This upload would take the media library over its size limit.', 413, {
      quotaBytes: quota,
      usedBytes: used,
      // What a retry/cancel decision in the upload queue needs (task 64).
      remainingBytes: Math.max(0, quota - used),
      incomingBytes,
    });
  }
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
/** Runs the antivirus check; when a scan is required (Settings → Upload limits, or MEDIA_REQUIRE_AV=1) an unavailable or failing scanner refuses the upload (503). */
async function scanOrRefuse(buffer: Buffer): Promise<void> {
  const result = await scanBuffer(buffer);
  if (result === 'infected') throw new MediaError('INFECTED_FILE', 'The antivirus scanner on this server flagged the file.', 400);
  if (result === 'skipped' && (getEnvConfig().MEDIA_REQUIRE_AV === 'true' || requireAvScanner())) {
    throw new MediaError('AV_UNAVAILABLE', 'Uploads are refused because an antivirus scan is required (Settings → Upload limits) and no working scanner is available on this server.', 503);
  }
}

/** Sanitized-only SVG (owner decision DP-H1): rebuilt from an allow-list, stored as .svg, no raster variants. */
async function storeSvg(
  db: MayoDB,
  params: Parameters<typeof processAndStoreMedia>[1]
): Promise<MediaAssetDTO> {
  const mismatch = checkDeclaredUpload(params.originalName, params.declaredMime, 'image/svg+xml');
  if (mismatch) throw new MediaError('UNSUPPORTED_MEDIA_TYPE', `Upload refused: ${mismatch}.`, 415);
  const clean = sanitizeSvg(params.buffer);
  if (!clean) {
    throw new MediaError(
      'INVALID_FILE_TYPE',
      'This SVG could not be cleaned safely (it is damaged, too large, or carries document entities). Upload a simpler SVG, or a PNG, JPEG, WebP, GIF or AVIF picture instead.',
      400
    );
  }
  const bytes = Buffer.from(clean.svg, 'utf8');
  await scanOrRefuse(bytes);
  const limit = getEnvConfig().MAX_UPLOAD_SIZE_MB * 1024 * 1024;
  if (bytes.length > limit) {
    throw new MediaError('FILE_TOO_LARGE', `The file is larger than ${getEnvConfig().MAX_UPLOAD_SIZE_MB} MB.`, 413);
  }
  const now = new Date();
  const relDir = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const storage = params.storage ?? getStorageProvider(params.uploadsDir);
  const id = randomUUID();
  const nowIso = now.toISOString();
  const fileName = `${relDir}/${id}.svg`;
  await storage.putObject(fileName, bytes, 'image/svg+xml');
  try {
    await execRun(db.insert(mediaAssets).values({
      id,
      fileName,
      originalName: params.originalName,
      mimeType: 'image/svg+xml',
      fileSize: bytes.length,
      width: clean.width,
      height: clean.height,
      altText: params.altText ?? null,
      variantsJson: JSON.stringify({ checksum: createHash('sha256').update(bytes).digest('hex') }),
      uploadedBy: params.uploadedBy,
      folderId: params.folderId ?? null,
      createdAt: nowIso,
    }));
  } catch (err) {
    await storage.deleteObject(fileName).catch(() => undefined);
    throw err;
  }
  const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return (await attachDuplicateOf(db, [toMediaDTO(row)]))[0]!;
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
    /** Replace-file checks the quota itself, net of the file being replaced. */
    skipQuotaCheck?: boolean;
  }
): Promise<MediaAssetDTO> {
  if (!params.skipQuotaCheck) await assertWithinQuota(db, params.buffer.length);
  if (params.folderId) await assertFolderExists(db, params.folderId);
  const detectedMime = detectMimeFromMagicBytes(params.buffer);
  if (!detectedMime && sniffVideo(params.buffer)) {
    // An MP4 with a video track is video; an audio-only MP4/M4A falls through to audio.
    // A WebM never sniffs as audio, so a failed check there is a refused video, not audio.
    const video = validateVideo(params.buffer);
    const namedVideo = /\.(mp4|m4v|webm)$/i.test(params.originalName)
      || (params.declaredMime ?? '').toLowerCase().startsWith('video/');
    if (video.ok && namedVideo) return storeVideo(db, params);
    if (sniffVideo(params.buffer) === 'video/webm') return storeVideo(db, params);
    if (video.ok && !sniffAudio(params.buffer)) return storeVideo(db, params);
  }
  if (!detectedMime && sniffAudio(params.buffer)) {
    return storeAudio(db, params);
  }
  if (!detectedMime && looksLikeSvg(params.buffer)) {
    return storeSvg(db, params);
  }
  if (!detectedMime) {
    throw new MediaError(
      'INVALID_FILE_TYPE',
      'Unsupported or invalid file format. Allowed types: JPEG, PNG, WebP, GIF, AVIF, SVG, PDF, MP3, M4A, MP4, WebM.',
      400
    );
  }
  const mismatch = checkDeclaredUpload(params.originalName, params.declaredMime, detectedMime);
  if (mismatch) throw new MediaError('UNSUPPORTED_MEDIA_TYPE', `Upload refused: ${mismatch}.`, 415);
  if (detectedMime === 'application/pdf' && process.env['MAYO_ALLOW_PDF_ACTIONS'] !== '1') {
    const { actions, unscannable } = scanPdfActiveContent(params.buffer);
    if (actions.length) {
      throw new MediaError('INVALID_FILE_TYPE', `PDF refused: it contains active content (${actions.map((a) => '/' + a).join(', ')}).`, 400);
    }
    if (unscannable) {
      throw new MediaError('INVALID_FILE_TYPE', `PDF refused: it cannot be fully checked for active content (${unscannable}).`, 400);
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
          variantsJson: JSON.stringify({ checksum: createHash('sha256').update(params.buffer).digest('hex') }),
          uploadedBy: params.uploadedBy,
          folderId: params.folderId ?? null,
          createdAt: nowIso,
        }));

      const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
      return (await attachDuplicateOf(db, [toMediaDTO(row)]))[0]!;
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
      checksum: createHash('sha256').update(params.buffer).digest('hex'),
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
    return (await attachDuplicateOf(db, [toMediaDTO(row)]))[0]!;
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
  params: { buffer: Buffer; originalName: string; altText?: string; uploadedBy: string; uploadsDir: string; storage?: StorageProvider; declaredMime?: string; folderId?: string | null; skipQuotaCheck?: boolean }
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
      variantsJson: JSON.stringify({ checksum: createHash('sha256').update(params.buffer).digest('hex') }),
      uploadedBy: params.uploadedBy,
          folderId: params.folderId ?? null,
      createdAt: now.toISOString(),
    }));
  } catch (err) {
    await storage.deleteObject(fileName).catch(() => undefined);
    throw err;
  }
  const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return (await attachDuplicateOf(db, [toMediaDTO(row)]))[0]!;
}


/**
 * Task 72: an MP4 or WebM video file, stored as is (no transcoding, no poster frame)
 * under a random server-made name after a full content check (see video-validator.ts).
 */
async function storeVideo(
  db: MayoDB,
  params: { buffer: Buffer; originalName: string; altText?: string; uploadedBy: string; uploadsDir: string; storage?: StorageProvider; declaredMime?: string; folderId?: string | null; skipQuotaCheck?: boolean }
): Promise<MediaAssetDTO> {
  const limitMb = getEnvConfig().MAX_VIDEO_UPLOAD_SIZE_MB;
  if (params.buffer.length > limitMb * 1024 * 1024) {
    throw new MediaError('FILE_TOO_LARGE', `The video file is larger than ${limitMb} MB.`, 413);
  }
  const check = validateVideo(params.buffer);
  if (!check.ok) throw new MediaError('INVALID_VIDEO', `Not a valid MP4 or WebM video file: ${check.reason}.`, 400);
  const nameProblem = checkVideoFileName(params.originalName, check.mime) ?? checkDeclaredVideoType(params.declaredMime, check.mime);
  if (nameProblem) throw new MediaError('INVALID_VIDEO', `Video upload refused: ${nameProblem}.`, 400);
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
      variantsJson: JSON.stringify({ checksum: createHash('sha256').update(params.buffer).digest('hex') }),
      uploadedBy: params.uploadedBy,
      folderId: params.folderId ?? null,
      createdAt: now.toISOString(),
    }));
  } catch (err) {
    await storage.deleteObject(fileName).catch(() => undefined);
    throw err;
  }
  const row = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return (await attachDuplicateOf(db, [toMediaDTO(row)]))[0]!;
}

export interface ChecksumBackfillReport {
  /** Rows with no checksum that were looked at. */
  scanned: number;
  /** Rows that got (or, dry-run, would get) a checksum. */
  filled: number;
  /** Rows whose stored file could not be read. */
  missing: number;
  dryRun: boolean;
}

/**
 * Task 63: fills the sha256 checksum for files uploaded before checksums were kept,
 * hashing the stored main file. That is not the uploaded bytes for pictures (the main
 * file is the processed WebP), so the row is marked `checksumSource: 'stored'`:
 * old files still match each other for duplicate detection, and never falsely match
 * a new upload. Trashed files are included; their bytes still count toward quota.
 */
export async function backfillMediaChecksums(
  db: MayoDB,
  storage: StorageProvider,
  options: { dryRun?: boolean; limit?: number } = {}
): Promise<ChecksumBackfillReport> {
  if (!storage.getObject) {
    throw new MediaError('STORAGE_UNSUPPORTED', 'Storage provider does not support reading objects for checksum backfill.', 501);
  }
  const limit = Math.min(10_000, Math.max(1, options.limit ?? 1000));
  const rows = await execAll(db.select().from(mediaAssets).orderBy(asc(mediaAssets.createdAt), asc(mediaAssets.id)));
  const report: ChecksumBackfillReport = { scanned: 0, filled: 0, missing: 0, dryRun: Boolean(options.dryRun) };
  for (const row of rows) {
    if (report.scanned >= limit) break;
    const variants = parseVariants(row);
    if (variants.checksum) continue;
    report.scanned += 1;
    let bytes: Buffer;
    try {
      bytes = await storage.getObject(row.fileName);
    } catch {
      report.missing += 1;
      continue;
    }
    report.filled += 1;
    if (!options.dryRun) {
      const next: MediaAssetVariants = {
        ...variants,
        checksum: createHash('sha256').update(bytes).digest('hex'),
        checksumSource: 'stored',
      };
      await execRun(db.update(mediaAssets).set({ variantsJson: JSON.stringify(next) }).where(eq(mediaAssets.id, row.id)));
    }
  }
  return report;
}

/** Pictures not marked decorative (the flag lives in variants_json, so no migration is needed). */
const NOT_DECORATIVE = sql`coalesce(${mediaAssets.variantsJson}, '') NOT LIKE '%"decorative":true%'`;

export async function listMediaAssets(
  db: MayoDB,
  options: {
    search?: string;
    page?: number;
    limit?: number;
    /** image | pdf | audio | video, or an exact mime type. */
    type?: string;
    uploadedBy?: string;
    /** ISO date (inclusive). */
    from?: string;
    to?: string;
    /** Images with no alt text. */
    missingAlt?: boolean;
    /** A folder id, or 'root' for files not in any folder. */
    folder?: string;
    /** Only files nothing references (task 63). */
    unused?: boolean;
    /** Only files that share their checksum with another file (task 63). */
    duplicate?: boolean;
    /** True lists only the trash; the library list (default) never shows trashed files. */
    trashed?: boolean;
    sort?: 'newest' | 'oldest' | 'name' | 'size';
  } = {}
): Promise<{ items: MediaAssetDTO[]; pagination: { total: number; page: number; limit: number; totalPages: number } }> {
  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(100, Math.max(1, options.limit ?? 24));
  const search = options.search?.trim() ?? '';

  const conditions: SQL[] = [
    options.trashed ? sql`${mediaAssets.deletedAt} IS NOT NULL` : sql`${mediaAssets.deletedAt} IS NULL`,
  ];
  if (search) {
    // % and _ in the search are letters, not wildcards; caption/title live in variants_json.
    const pattern = `%${search.toLowerCase().replace(/[!%_]/g, '!$&')}%`;
    const cond = or(
      sql`lower(${mediaAssets.originalName}) LIKE ${pattern} ESCAPE '!'`,
      sql`lower(coalesce(${mediaAssets.altText}, '')) LIKE ${pattern} ESCAPE '!'`,
      sql`lower(coalesce(${mediaAssets.variantsJson}, '')) LIKE ${pattern} ESCAPE '!'`
    );
    if (cond) conditions.push(cond);
  }
  if (options.type) {
    const t = options.type.toLowerCase();
    const cond = ['image', 'audio', 'video', 'pdf'].includes(t)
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
  const order =
    options.trashed && !options.sort
      ? [desc(mediaAssets.deletedAt), asc(mediaAssets.id)]
      : options.sort === 'oldest'
      ? [asc(mediaAssets.createdAt), asc(mediaAssets.id)]
      : options.sort === 'name'
        ? [asc(sql`lower(${mediaAssets.originalName})`), asc(mediaAssets.id)]
        : options.sort === 'size'
          ? [desc(mediaAssets.fileSize), asc(mediaAssets.id)]
          : [desc(mediaAssets.createdAt), asc(mediaAssets.id)];
  const offset = (page - 1) * limit;

  // Unused/duplicate are worked out from scans, so those lists filter before paging in memory.
  if (options.unused || options.duplicate) {
    let rows = await execAll(db.select().from(mediaAssets).where(whereClause).orderBy(...order));
    if (options.unused) {
      const used = await findUsedMediaIds(db);
      rows = rows.filter((r) => !used.has(r.id.toLowerCase()));
    }
    if (options.duplicate) {
      // A copy counts even when its twin is outside the folder/search filter
      // the list is showing; only the trash/library split still applies.
      const peers = await execAll(
        db.select({ variantsJson: mediaAssets.variantsJson }).from(mediaAssets)
          .where(options.trashed ? sql`${mediaAssets.deletedAt} IS NOT NULL` : sql`${mediaAssets.deletedAt} IS NULL`)
      );
      const counts = new Map<string, number>();
      for (const r of peers) {
        let checksum: string | undefined;
        try { checksum = r.variantsJson ? (JSON.parse(r.variantsJson) as MediaAssetVariants).checksum : undefined; } catch { checksum = undefined; }
        if (checksum) counts.set(checksum, (counts.get(checksum) ?? 0) + 1);
      }
      rows = rows.filter((r) => {
        const checksum = parseVariants(r).checksum;
        return !!checksum && (counts.get(checksum) ?? 0) > 1;
      });
    }
    const total = rows.length;
    return {
      items: await attachDuplicateOf(db, rows.slice(offset, offset + limit).map(toMediaDTO)),
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  const countRow = await execGet(db
    .select({ count: sql<number>`count(*)` })
    .from(mediaAssets)
    .where(whereClause));
  const total = Number(countRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));

  const rows = await execAll(db
    .select()
    .from(mediaAssets)
    .where(whereClause)
    .orderBy(...order)
    .limit(limit)
    .offset(offset));

  return {
    items: await attachDuplicateOf(db, rows.map(toMediaDTO)),
    pagination: { total, page, limit, totalPages },
  };
}


/** Counts and bytes per kind, plus how many images still lack alt text (GET /media/stats). */
export async function getMediaStats(db: MayoDB): Promise<{
  total: number;
  totalBytes: number;
  byType: Record<'image' | 'pdf' | 'audio' | 'video' | 'other', { count: number; bytes: number }>;
  missingAlt: number;
  /** Files in the trash (not counted in total; their bytes still count toward the quota). */
  trashed: number;
  /** Bytes held by trashed files; quota remainingBytes is net of these. */
  trashedBytes: number;
  /** Files nothing references. */
  unused: number;
  /** Extra copies: files beyond the first with the same checksum. */
  duplicateCopies: number;
  quotaBytes: number | null;
  remainingBytes: number | null;
}> {
  const rows = await execAll(db
    .select({ mime: mediaAssets.mimeType, count: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${mediaAssets.fileSize}), 0)` })
    .from(mediaAssets)
    .where(sql`${mediaAssets.deletedAt} IS NULL`)
    .groupBy(mediaAssets.mimeType));
  const byType = {
    image: { count: 0, bytes: 0 },
    pdf: { count: 0, bytes: 0 },
    audio: { count: 0, bytes: 0 },
    video: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
  };
  let total = 0;
  let totalBytes = 0;
  for (const r of rows) {
    const kind = r.mime.startsWith('image/') ? 'image' : r.mime === 'application/pdf' ? 'pdf' : r.mime.startsWith('audio/') ? 'audio' : r.mime.startsWith('video/') ? 'video' : 'other';
    byType[kind].count += Number(r.count);
    byType[kind].bytes += Number(r.bytes);
    total += Number(r.count);
    totalBytes += Number(r.bytes);
  }
  const alt = await execGet(db
    .select({ count: sql<number>`count(*)` })
    .from(mediaAssets)
    .where(and(sql`${mediaAssets.deletedAt} IS NULL`, like(mediaAssets.mimeType, 'image/%'), or(sql`${mediaAssets.altText} IS NULL`, eq(mediaAssets.altText, '')), NOT_DECORATIVE)));
  const all = await execAll(db.select({ id: mediaAssets.id, variantsJson: mediaAssets.variantsJson }).from(mediaAssets).where(sql`${mediaAssets.deletedAt} IS NULL`));
  const trashRow = await execGet(db.select({ count: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${mediaAssets.fileSize}), 0)` }).from(mediaAssets).where(sql`${mediaAssets.deletedAt} IS NOT NULL`));
  const used = await findUsedMediaIds(db);
  const checksumCounts = new Map<string, number>();
  for (const r of all) {
    let checksum: string | undefined;
    try { checksum = r.variantsJson ? (JSON.parse(r.variantsJson) as MediaAssetVariants).checksum : undefined; } catch { checksum = undefined; }
    if (checksum) checksumCounts.set(checksum, (checksumCounts.get(checksum) ?? 0) + 1);
  }
  const quotaBytes = await getMediaQuotaBytes(db);
  return {
    total,
    totalBytes,
    byType,
    missingAlt: Number(alt?.count ?? 0),
    trashed: Number(trashRow?.count ?? 0),
    trashedBytes: Number(trashRow?.bytes ?? 0),
    unused: all.filter((r) => !used.has(r.id.toLowerCase())).length,
    duplicateCopies: [...checksumCounts.values()].reduce((sum, n) => sum + Math.max(0, n - 1), 0),
    quotaBytes,
    // Trashed bytes still occupy the quota until purged (same rule as the upload check).
    remainingBytes: quotaBytes === null ? null : Math.max(0, quotaBytes - totalBytes - Number(trashRow?.bytes ?? 0)),
  };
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
  patch: { altText?: string; focalPoint?: MediaFocalPoint | null; decorative?: boolean; title?: string; caption?: string; description?: string },
  /** When set, only this user's own uploads may be changed. */
  ownerId?: string
): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (existing.deletedAt) {
    throw new MediaError('MEDIA_TRASHED', 'This file is in the trash. Restore it before editing.', 409);
  }
  if (ownerId !== undefined && existing.uploadedBy !== ownerId) {
    throw new MediaError('MEDIA_FORBIDDEN', 'You can only edit media you uploaded.', 403);
  }

  const variants = parseVariants(existing);
  if (patch.focalPoint !== undefined) {
    variants.focalPoint = patch.focalPoint;
  }
  if (patch.decorative !== undefined) {
    if (patch.decorative) variants.decorative = true;
    else delete variants.decorative;
  }
  for (const key of ['title', 'caption', 'description'] as const) {
    if (patch[key] !== undefined) variants[key] = patch[key]!.trim() || null;
  }
  const variantsChanged =
    patch.focalPoint !== undefined || patch.decorative !== undefined ||
    patch.title !== undefined || patch.caption !== undefined || patch.description !== undefined;

  await execRun(
    db
      .update(mediaAssets)
      .set({
        // A decorative picture has an empty description on purpose.
        ...(patch.altText !== undefined ? { altText: patch.altText } : patch.decorative ? { altText: '' } : {}),
        ...(variantsChanged ? { variantsJson: JSON.stringify(variants) } : {}),
      })
      .where(eq(mediaAssets.id, id))
  );
  const updated = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return (await attachDuplicateOf(db, [toMediaDTO(updated)]))[0]!;
}

/** Where one asset is used (GET /media/:id/usage); 404 when the asset does not exist. */
/** One asset by id (the library list was the only read before). Trashed rows are returned; the route gates them. */
export async function getMediaAsset(db: MayoDB, id: string): Promise<MediaAssetDTO> {
  const row = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!row) throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  return (await attachDuplicateOf(db, [toMediaDTO(row)]))[0]!;
}

export async function getMediaUsage(db: MayoDB, id: string): Promise<{ id: string; inUse: boolean; referrers: Awaited<ReturnType<typeof findMediaReferrers>> }> {
  const existing = await execGet(db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  const referrers = await findMediaReferrers(db, id);
  return { id, inUse: referrers.length > 0, referrers };
}

/**
 * Replaces the file behind an asset (task 63): same id, folder, alt text and words,
 * new picture/document. The new file goes through the whole upload pipeline first,
 * so a refused replacement leaves the old file untouched. The new bytes are then
 * written under the asset's existing storage keys, so every address already
 * embedded in content keeps working and still names this asset. A replacement
 * whose stored form would need a different main extension (a PDF for a picture,
 * an MP3 for an M4A, …) is refused instead of breaking those addresses; upload it
 * as a new file. Within pictures the main file and the responsive variants are
 * always WebP, so they keep their addresses across formats; only the "-original"
 * variant follows the new source format's extension.
 */
export async function replaceMediaAsset(
  db: MayoDB,
  id: string,
  params: {
    buffer: Buffer;
    originalName: string;
    declaredMime?: string;
    uploadedBy: string;
    uploadsDir: string;
    storage?: StorageProvider;
    /** When set, only this user's own uploads may be replaced. */
    ownerId?: string;
  }
): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  if (existing.deletedAt) {
    throw new MediaError('MEDIA_TRASHED', 'This file is in the trash. Restore it before replacing it.', 409);
  }
  if (params.ownerId !== undefined && existing.uploadedBy !== params.ownerId) {
    throw new MediaError('MEDIA_FORBIDDEN', 'You can only edit media you uploaded.', 403);
  }
  await assertWithinQuota(db, params.buffer.length, existing.fileSize);
  const storage = params.storage ?? getStorageProvider(params.uploadsDir);
  if (!storage.getObject) {
    throw new MediaError('STORAGE_UNSUPPORTED', 'Storage provider does not support reading objects for replace.', 501);
  }
  const fresh = await processAndStoreMedia(db, {
    buffer: params.buffer,
    originalName: params.originalName,
    declaredMime: params.declaredMime,
    altText: existing.altText ?? undefined,
    uploadedBy: params.uploadedBy,
    uploadsDir: params.uploadsDir,
    storage,
    folderId: existing.folderId ?? null,
    skipQuotaCheck: true,
  });
  const oldVariants = parseVariants(existing);
  const dir = posix.dirname(existing.fileName);
  const keyOf = (url: string) => `${dir}/${posix.basename(new URL(url, 'http://local').pathname)}`;
  const oldKeys = [existing.fileName, ...[oldVariants.thumbnail, oldVariants.medium, oldVariants.large, oldVariants.original]
    .filter((u): u is string => Boolean(u)).map(keyOf)];
  let newKeys: string[] = [];
  // Set once the new bytes are written over the old keys; until the row
  // update lands, any failure must put the old bytes back (task 63).
  let restoreOverwritten: (() => Promise<void>) | null = null;
  let rowUpdated = false;
  try {
    const freshRow = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, fresh.id))))!;
    const extOf = (key: string) => posix.extname(key).slice(1).toLowerCase();
    if (extOf(freshRow.fileName) !== extOf(existing.fileName)) {
      throw new MediaError(
        'MEDIA_REPLACE_TYPE_MISMATCH',
        'A replacement must be the same kind of file, so addresses already used in content keep working. Upload this as a new file instead.',
        415
      );
    }
    // Copy plan: each freshly stored file onto the key this asset already uses.
    const freshDir = posix.dirname(freshRow.fileName);
    const oldBase = posix.basename(existing.fileName, posix.extname(existing.fileName));
    const originalMime: Record<string, string> = {
      jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
    };
    const plan: Array<{ from: string; to: string; contentType: string; variant?: 'thumbnail' | 'medium' | 'large' | 'original' }> = [
      { from: freshRow.fileName, to: existing.fileName, contentType: fresh.mimeType },
    ];
    const variantSuffix = { thumbnail: '-thumb.webp', medium: '-med.webp', large: '-large.webp' } as const;
    for (const variant of ['thumbnail', 'medium', 'large', 'original'] as const) {
      const freshUrl = fresh.variants[variant];
      if (!freshUrl) continue;
      const from = `${freshDir}/${posix.basename(new URL(freshUrl, 'http://local').pathname)}`;
      const to = variant === 'original'
        ? `${dir}/${oldBase}-original.${extOf(from)}`
        : oldVariants[variant] ? keyOf(oldVariants[variant]) : `${dir}/${oldBase}${variantSuffix[variant]}`;
      plan.push({
        from,
        to,
        variant,
        contentType: variant === 'original' ? (originalMime[extOf(from)] ?? 'application/octet-stream') : 'image/webp',
      });
    }
    // Read every new file before writing any existing key, so a failed read
    // leaves the old files untouched. The old bytes of every key about to be
    // overwritten are read too (task 63 follow-up): if a write fails part-way
    // or the row update fails after the writes, the keys already overwritten
    // are put back and any brand-new variant key is removed, so the asset
    // never serves a half-replaced set of files.
    const copies = await Promise.all(plan.map(async (step) => ({ ...step, bytes: await storage.getObject!(step.from) })));
    const backups = new Map<string, { bytes: Buffer; contentType: string } | null>();
    for (const copy of copies) {
      if (backups.has(copy.to)) continue;
      const old = oldKeys.includes(copy.to)
        ? await storage.getObject!(copy.to).catch(() => null)
        : null;
      backups.set(copy.to, old ? { bytes: old, contentType: copy.contentType } : null);
    }
    const written: string[] = [];
    restoreOverwritten = async () => {
      for (const key of written) {
        const backup = backups.get(key);
        if (backup) await storage.putObject(key, backup.bytes, backup.contentType).catch(() => undefined);
        else await storage.deleteObject(key).catch(() => undefined);
      }
      written.length = 0;
    };
    for (const copy of copies) {
      // Recorded before the write: a write that fails part-way may still
      // have replaced the object, and restoring it is always safe.
      written.push(copy.to);
      await storage.putObject(copy.to, copy.bytes, copy.contentType);
    }
    newKeys = copies.map((c) => c.to);

    const variants: MediaAssetVariants = {
      ...(oldVariants.title !== undefined ? { title: oldVariants.title } : {}),
      ...(oldVariants.caption !== undefined ? { caption: oldVariants.caption } : {}),
      ...(oldVariants.description !== undefined ? { description: oldVariants.description } : {}),
      ...(oldVariants.focalPoint !== undefined ? { focalPoint: oldVariants.focalPoint } : {}),
      ...(oldVariants.decorative !== undefined ? { decorative: oldVariants.decorative } : {}),
      checksum: fresh.checksum ?? undefined,
    };
    for (const copy of copies) {
      if (copy.variant) variants[copy.variant] = storage.getPublicUrl(copy.to);
    }
    await execRun(
      db.update(mediaAssets).set({
        // fileName stays: the new bytes now live under the existing keys.
        originalName: fresh.originalName,
        mimeType: fresh.mimeType,
        fileSize: fresh.fileSize,
        width: fresh.width,
        height: fresh.height,
        variantsJson: JSON.stringify(variants),
      }).where(eq(mediaAssets.id, id))
    );
    rowUpdated = true;
  } catch (err) {
    // The row still describes the old file, so the old bytes go back before
    // the temporary fresh asset is dropped.
    if (!rowUpdated && restoreOverwritten) await restoreOverwritten();
    await deleteMediaAsset(db, fresh.id, params.uploadsDir, storage, { force: true }).catch(() => undefined);
    throw err;
  }
  // The fresh row and its temporary files are duplicates now; drop both.
  await deleteMediaAsset(db, fresh.id, params.uploadsDir, storage, { force: true });
  // Remove any old key the replacement did not reuse (e.g. "-original.png"
  // after a JPEG replacement wrote "-original.jpg").
  for (const key of oldKeys) {
    if (newKeys.includes(key)) continue;
    await storage.deleteObject(key).catch(() => undefined);
  }
  const updated = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return (await attachDuplicateOf(db, [toMediaDTO(updated)]))[0]!;
}

export async function cropMediaAsset(
  db: MayoDB,
  id: string,
  crop: { x: number; y: number; width: number; height: number },
  uploadedBy: string,
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir),
  /** When set, only this user's own uploads may be cropped. */
  ownerId?: string
): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (existing.deletedAt) {
    throw new MediaError('MEDIA_TRASHED', 'This file is in the trash. Restore it before cropping.', 409);
  }
  if (ownerId !== undefined && existing.uploadedBy !== ownerId) {
    throw new MediaError('MEDIA_FORBIDDEN', 'You can only edit media you uploaded.', 403);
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

export interface MediaTransform {
  /** Clockwise degrees: 0, 90, 180 or 270. */
  rotate?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
}

/**
 * Rotates and/or flips an image into a NEW asset, like crop: the original file,
 * its address and every post using it are left exactly as they were.
 */
export async function transformMediaAsset(
  db: MayoDB,
  id: string,
  transform: MediaTransform,
  uploadedBy: string,
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir),
  /** When set, only this user's own uploads may be turned. */
  ownerId?: string
): Promise<MediaAssetDTO> {
  const rotate = transform.rotate ?? 0;
  if (![0, 90, 180, 270].includes(rotate) || (rotate === 0 && !transform.flipHorizontal && !transform.flipVertical)) {
    throw new MediaError('INVALID_TRANSFORM', 'Choose a turn of 90, 180 or 270 degrees, or a flip.', 400);
  }
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (existing.deletedAt) {
    throw new MediaError('MEDIA_TRASHED', 'This file is in the trash. Restore it before turning it.', 409);
  }
  if (ownerId !== undefined && existing.uploadedBy !== ownerId) {
    throw new MediaError('MEDIA_FORBIDDEN', 'You can only edit media you uploaded.', 403);
  }
  if (!existing.mimeType.startsWith('image/')) {
    throw new MediaError('INVALID_MEDIA_TYPE', 'Only image assets can be turned or flipped.', 400);
  }
  if (!storage.getObject) {
    throw new MediaError('STORAGE_UNSUPPORTED', 'Storage provider does not support reading objects for editing.', 501);
  }
  const variants = existing.variantsJson ? (JSON.parse(existing.variantsJson) as MediaAssetVariants) : {};
  const dir = posix.dirname(existing.fileName);
  const sourceKey = variants.original
    ? `${dir}/${posix.basename(new URL(variants.original, 'http://local').pathname)}`
    : existing.fileName;
  const sourceBuffer = await storage.getObject(sourceKey);
  // First bake in the camera orientation, then turn/flip the upright picture.
  const upright = await sharp(sourceBuffer, { limitInputPixels: 40_000_000 }).rotate().webp({ quality: 95 }).toBuffer();
  let edit = sharp(upright, { limitInputPixels: 40_000_000 });
  if (rotate !== 0) edit = edit.rotate(rotate);
  if (transform.flipHorizontal) edit = edit.flop();
  if (transform.flipVertical) edit = edit.flip();
  const edited = await edit.webp({ quality: 95 }).toBuffer();
  if (edited.length > getEnvConfig().MAX_UPLOAD_SIZE_MB * 1024 * 1024) {
    throw new MediaError('FILE_TOO_LARGE', 'Edited image exceeds the maximum upload size.', 413);
  }
  const baseName = existing.originalName.replace(/\.[^.]+$/, '') || 'image';
  const suffix = rotate !== 0 ? `turned-${rotate}` : transform.flipHorizontal ? 'flipped' : 'flipped-vertical';
  return processAndStoreMedia(db, {
    buffer: edited,
    originalName: `${baseName}-${suffix}.webp`,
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
    sql`${mediaAssets.deletedAt} IS NULL`,
    ownerId !== undefined ? eq(mediaAssets.uploadedBy, ownerId) : undefined
  );
  const editable = await execAll(db.select({ id: mediaAssets.id }).from(mediaAssets).where(where));
  if (editable.length === 0) return 0;
  await execRun(db.update(mediaAssets).set({ altText }).where(inArray(mediaAssets.id, editable.map((r) => r.id))));
  return editable.length;
}

export interface BulkDeleteResult {
  id: string;
  deleted: boolean;
  /** Why it was kept (MEDIA_IN_USE / MEDIA_NOT_FOUND / MEDIA_NOT_TRASHED), when deleted is false. */
  code?: string;
  referrers?: unknown;
}

/**
 * Trashes each asset it can (or, with permanent, purges each trashed asset);
 * in-use, live (for permanent) and missing files are reported per item, not
 * silently skipped. `deleted` keeps its old meaning for callers; `trashed`
 * says how many of them only moved to the trash.
 */
export async function bulkDeleteMediaAssets(
  db: MayoDB,
  ids: string[],
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir),
  options: { force?: boolean; permanent?: boolean } = {}
): Promise<{ deleted: number; trashed: number; results: BulkDeleteResult[] }> {
  const results: BulkDeleteResult[] = [];
  for (const id of [...new Set(ids)]) {
    try {
      if (options.permanent) {
        await deleteMediaAsset(db, id, uploadsDir, storage, { force: options.force, requireTrashed: true });
      } else {
        await trashMediaAsset(db, id, { force: options.force });
      }
      results.push({ id, deleted: true });
    } catch (err) {
      if (err instanceof MediaError && (err.code === 'MEDIA_NOT_FOUND' || err.code === 'MEDIA_IN_USE' || err.code === 'MEDIA_NOT_TRASHED')) {
        const referrers = (err.details as { referrers?: unknown } | undefined)?.referrers;
        results.push({ id, deleted: false, code: err.code, ...(referrers !== undefined ? { referrers } : {}) });
      } else {
        throw err;
      }
    }
  }
  const deleted = results.filter((r) => r.deleted).length;
  return { deleted, trashed: options.permanent ? 0 : deleted, results };
}

export interface BulkRestoreResult {
  id: string;
  restored: boolean;
  /** Why it stayed in the trash (MEDIA_NOT_FOUND / MEDIA_NOT_TRASHED), when restored is false. */
  code?: string;
}

/** Restores each trashed asset it can; missing and live files are reported per item. */
export async function bulkRestoreMediaAssets(
  db: MayoDB,
  ids: string[]
): Promise<{ restored: number; results: BulkRestoreResult[] }> {
  const results: BulkRestoreResult[] = [];
  for (const id of [...new Set(ids)]) {
    try {
      await restoreMediaAsset(db, id);
      results.push({ id, restored: true });
    } catch (err) {
      if (err instanceof MediaError && (err.code === 'MEDIA_NOT_FOUND' || err.code === 'MEDIA_NOT_TRASHED')) {
        results.push({ id, restored: false, code: err.code });
      } else {
        throw err;
      }
    }
  }
  return { restored: results.filter((r) => r.restored).length, results };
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

/**
 * Moves a file to the trash (task 63): deleted_at is set and the bytes stay,
 * so restore is exact and an embed that still names the file keeps working
 * until purge. In-use files refuse unless forced, as a hard delete did.
 * Trashing an already-trashed file is a no-op that keeps the original
 * deleted_at, so the retention clock never restarts.
 */
export async function trashMediaAsset(
  db: MayoDB,
  id: string,
  options: { force?: boolean } = {}
): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (existing.deletedAt) return toMediaDTO(existing);
  if (!options.force) {
    const referrers = await findMediaReferrers(db, id);
    if (referrers.length > 0) {
      throw new MediaError('MEDIA_IN_USE', 'This file is still used. Remove it from the content first, or delete anyway.', 409, {
        referrers,
      });
    }
  }
  // Guarded on still-live: a parallel trash keeps whichever deleted_at landed first.
  await execRun(
    db.update(mediaAssets)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(mediaAssets.id, id), sql`${mediaAssets.deletedAt} IS NULL`))
  );
  const updated = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return toMediaDTO(updated);
}

/** Brings a trashed file back into the library, folder and words untouched. */
export async function restoreMediaAsset(db: MayoDB, id: string): Promise<MediaAssetDTO> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (!existing.deletedAt) {
    throw new MediaError('MEDIA_NOT_TRASHED', 'This file is not in the trash.', 409);
  }
  await execRun(
    db.update(mediaAssets)
      .set({ deletedAt: null })
      .where(and(eq(mediaAssets.id, id), sql`${mediaAssets.deletedAt} IS NOT NULL`))
  );
  const updated = (await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id))))!;
  return toMediaDTO(updated);
}

/**
 * Permanently deletes a file: row and bytes. The API only allows this from
 * the trash (requireTrashed), so a stray DELETE can never destroy bytes;
 * internal cleanup (a failed replace) deletes its own fresh row directly.
 * Returns false when onlyIfTrashedBefore no longer holds (restored meanwhile).
 */
export async function deleteMediaAsset(
  db: MayoDB,
  id: string,
  uploadsDir: string,
  storage: StorageProvider = getStorageProvider(uploadsDir),
  options: { force?: boolean; requireTrashed?: boolean; onlyIfTrashedBefore?: string } = {}
): Promise<boolean> {
  const existing = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (!existing) {
    throw new MediaError('MEDIA_NOT_FOUND', 'Media asset not found.', 404);
  }
  if (options.requireTrashed && !existing.deletedAt) {
    throw new MediaError('MEDIA_NOT_TRASHED', 'Move this file to the trash before deleting it forever.', 409);
  }
  if (options.onlyIfTrashedBefore !== undefined && (!existing.deletedAt || existing.deletedAt > options.onlyIfTrashedBefore)) {
    return false;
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
    const variants = parseVariants(existing);
    for (const url of [variants.thumbnail, variants.medium, variants.large, variants.original]) {
      if (url) keys.push(`${dir}/${posix.basename(new URL(url, 'http://local').pathname)}`);
    }
  }
  // Row first: if it can't be removed, the files must still be there for the asset that remains.
  // The trash guard is repeated in the delete, so a restore racing the purge wins.
  const guard = options.onlyIfTrashedBefore !== undefined
    ? and(eq(mediaAssets.id, id), sql`${mediaAssets.deletedAt} IS NOT NULL`, lte(mediaAssets.deletedAt, options.onlyIfTrashedBefore))
    : eq(mediaAssets.id, id);
  await execRun(db.delete(mediaAssets).where(guard));
  const stillThere = await execGet(db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.id, id)));
  if (stillThere) return false;
  for (const key of keys) {
    try {
      await storage.deleteObject(key);
    } catch {
      // Keep going: one missing file must not leave the rest behind.
    }
  }
  return true;
}

/**
 * Retention purge for the trash: permanently deletes files trashed longer
 * than retentionDays ago (the trash_retention_days setting; 0 keeps trash
 * forever). At most one batch per run. A file content still references is
 * kept, however old: the purge must never break a page on its own. The
 * caller fires delete_attachment for each purged id via onPurged.
 */
export async function purgeExpiredMediaTrash(
  db: MayoDB,
  uploadsDir: string,
  options: {
    retentionDays: number;
    nowMs?: number;
    storage?: StorageProvider;
    onPurged?: (mediaId: string) => void;
  }
): Promise<number> {
  if (options.retentionDays === 0) return 0;
  const cutoff = new Date((options.nowMs ?? Date.now()) - options.retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const due = await execAll(
    db.select({ id: mediaAssets.id }).from(mediaAssets)
      .where(and(sql`${mediaAssets.deletedAt} IS NOT NULL`, lte(mediaAssets.deletedAt, cutoff)))
      .orderBy(asc(mediaAssets.deletedAt), asc(mediaAssets.id))
      .limit(100)
  );
  const storage = options.storage ?? getStorageProvider(uploadsDir);
  let purged = 0;
  for (const item of due) {
    const referrers = await findMediaReferrers(db, item.id);
    if (referrers.length > 0) continue;
    const gone = await deleteMediaAsset(db, item.id, uploadsDir, storage, { force: true, onlyIfTrashedBefore: cutoff });
    if (!gone) continue;
    options.onPurged?.(item.id);
    purged += 1;
  }
  return purged;
}
