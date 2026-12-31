/**
 * @module services/media/video-validator.ts
 * @description Strict content checks for video uploads (task 72): MP4 (`video/mp4`) and
 * WebM (`video/webm`), stored as-is with no transcoding. The file is parsed, never trusted
 * by name or browser MIME: an MP4 must be a well-formed ISO BMFF box tree with a video
 * brand, one `moov` and a `vide` track (audio may ride along); a WebM must be EBML with
 * DocType `webm`, a Segment, and a Tracks entry of type video with a `V_` codec.
 * Polyglots carrying HTML/script/PHP/SVG or a ZIP archive are refused, mirroring audio.
 */

export type VideoMimeType = 'video/mp4' | 'video/webm';

export type VideoCheckResult =
  | { ok: true; mime: VideoMimeType; ext: 'mp4' | 'webm' }
  | { ok: false; reason: string };

/** Cheap first look: does the buffer start like MP4 or WebM? (Full check: `validateVideo`.) */
export function sniffVideo(buffer: Buffer): VideoMimeType | null {
  if (buffer.length < 12) return null;
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') return 'video/mp4';
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return 'video/webm';
  return null;
}

const MARKUP_MARKERS = ['<script', '<html', '<!doctype', '<?php', '<svg', '<iframe', '<body', '<object', '<embed'];

function hasPolyglotMarkers(buffer: Buffer): string | null {
  for (let i = buffer.indexOf(0x3c); i !== -1; i = buffer.indexOf(0x3c, i + 1)) {
    for (const marker of MARKUP_MARKERS) {
      if (i + marker.length > buffer.length) continue;
      let hit = true;
      for (let j = 1; j < marker.length && hit; j += 1) {
        const byte = buffer[i + j]!;
        hit = (byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte) === marker.charCodeAt(j);
      }
      if (hit) return `the file contains "${marker}" (HTML/script/PHP/SVG content)`;
    }
  }
  const tail = buffer.subarray(Math.max(0, buffer.length - 65_557));
  if (tail.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) return 'the file carries a ZIP archive';
  return null;
}

// ---------------------------------------------------------------------------
// MP4 (ISO BMFF) — same box discipline as the audio validator, video track required
// ---------------------------------------------------------------------------

const VIDEO_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'M4V ', 'MSNV']);
const TOP_LEVEL_BOXES = new Set([
  'ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'uuid', 'udta', 'meta', 'pdin', 'moof', 'mfra', 'sidx', 'styp', 'emsg', 'prft',
]);

interface Box { type: string; start: number; end: number }

function readBoxes(buffer: Buffer, from: number, to: number): Box[] | null {
  const boxes: Box[] = [];
  let offset = from;
  while (offset < to) {
    if (offset + 8 > to) return null;
    let size = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
    if (!/^[\x20-\x7e\xa9]{4}$/.test(type)) return null;
    let header = 8;
    if (size === 1) {
      if (offset + 16 > to) return null;
      const big = buffer.readBigUInt64BE(offset + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = to - offset;
    }
    if (size < header || offset + size > to) return null;
    boxes.push({ type, start: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function validateMp4Video(buffer: Buffer): string | null {
  const top = readBoxes(buffer, 0, buffer.length);
  if (!top) return 'the MP4 box structure is malformed or truncated';
  const ftyp = top[0];
  if (!ftyp || ftyp.type !== 'ftyp') return 'the MP4 file does not start with an ftyp box';
  if (ftyp.end - ftyp.start < 8 || (ftyp.end - ftyp.start) % 4 !== 0) return 'the ftyp box is malformed';
  const brands = [buffer.subarray(ftyp.start, ftyp.start + 4).toString('latin1')];
  for (let i = ftyp.start + 8; i + 4 <= ftyp.end; i += 4) brands.push(buffer.subarray(i, i + 4).toString('latin1'));
  if (!brands.some((b) => VIDEO_BRANDS.has(b))) return 'the MP4 file has no video-compatible brand';
  for (const box of top) if (!TOP_LEVEL_BOXES.has(box.type)) return `unexpected MP4 box "${box.type}"`;
  const moovs = top.filter((b) => b.type === 'moov');
  if (moovs.length !== 1) return 'the MP4 file must have exactly one moov box';
  if (!top.some((b) => b.type === 'mdat' || b.type === 'moof')) return 'the MP4 file has no media data';

  const handlers: string[] = [];
  const moovChildren = readBoxes(buffer, moovs[0]!.start, moovs[0]!.end);
  if (!moovChildren) return 'the moov box is malformed';
  for (const trak of moovChildren.filter((b) => b.type === 'trak')) {
    const trakChildren = readBoxes(buffer, trak.start, trak.end);
    if (!trakChildren) return 'a track box is malformed';
    const mdia = trakChildren.find((b) => b.type === 'mdia');
    if (!mdia) return 'a track has no media box';
    const mdiaChildren = readBoxes(buffer, mdia.start, mdia.end);
    if (!mdiaChildren) return 'a media box is malformed';
    const hdlr = mdiaChildren.find((b) => b.type === 'hdlr');
    if (!hdlr || hdlr.end - hdlr.start < 12) return 'a track has no handler';
    handlers.push(buffer.subarray(hdlr.start + 8, hdlr.start + 12).toString('latin1'));
  }
  if (!handlers.includes('vide')) return 'the MP4 file has no video track';
  return null;
}

// ---------------------------------------------------------------------------
// WebM (EBML)
// ---------------------------------------------------------------------------

interface EbmlElement { id: number; start: number; end: number; headerEnd: number }

/** Reads one EBML element header at `offset`; size -1 means "to the end" (unknown size). */
function readEbmlElement(buffer: Buffer, offset: number, limit: number): (EbmlElement & { size: number }) | null {
  if (offset >= limit) return null;
  const first = buffer[offset]!;
  let idLength = 1;
  while (idLength <= 4 && !(first & (0x80 >> (idLength - 1)))) idLength += 1;
  if (idLength > 4 || offset + idLength > limit) return null;
  let id = 0;
  for (let i = 0; i < idLength; i += 1) id = id * 256 + buffer[offset + i]!;
  const sizeAt = offset + idLength;
  if (sizeAt >= limit) return null;
  const sizeFirst = buffer[sizeAt]!;
  let sizeLength = 1;
  while (sizeLength <= 8 && !(sizeFirst & (0x80 >> (sizeLength - 1)))) sizeLength += 1;
  if (sizeLength > 8 || sizeAt + sizeLength > limit) return null;
  let size = sizeFirst & (0xff >> sizeLength);
  let unknown = size === (1 << (7 - sizeLength + 1)) - 1 && sizeLength === 1;
  for (let i = 1; i < sizeLength; i += 1) {
    size = size * 256 + buffer[sizeAt + i]!;
    if (buffer[sizeAt + i] !== 0xff) unknown = false;
  }
  if (sizeLength > 1) unknown = size === 2 ** (7 * sizeLength) - 1;
  const headerEnd = sizeAt + sizeLength;
  const end = unknown ? limit : headerEnd + size;
  if (!unknown && end > limit) return null;
  return { id, start: offset, headerEnd, end, size: unknown ? -1 : size };
}

function ebmlChildren(buffer: Buffer, from: number, to: number): Array<EbmlElement & { size: number }> | null {
  const out: Array<EbmlElement & { size: number }> = [];
  let offset = from;
  while (offset < to) {
    const el = readEbmlElement(buffer, offset, to);
    if (!el || el.end <= offset) return null;
    out.push(el);
    offset = el.end;
  }
  return offset === to ? out : null;
}

const EBML_HEADER = 0x1a45dfa3;
const EBML_DOCTYPE = 0x4282;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const CODEC_ID = 0x86;

function validateWebm(buffer: Buffer): string | null {
  const top = ebmlChildren(buffer, 0, buffer.length);
  if (!top || top.length < 2) return 'the WebM element structure is malformed or truncated';
  const header = top[0]!;
  if (header.id !== EBML_HEADER) return 'the WebM file does not start with an EBML header';
  const headerChildren = ebmlChildren(buffer, header.headerEnd, header.end);
  if (!headerChildren) return 'the EBML header is malformed';
  const docType = headerChildren.find((c) => c.id === EBML_DOCTYPE);
  if (!docType || buffer.subarray(docType.headerEnd, docType.end).toString('latin1') !== 'webm') {
    return 'the file is not WebM (DocType is not "webm")';
  }
  const segment = top.find((c) => c.id === SEGMENT);
  if (!segment) return 'the WebM file has no Segment';
  const segmentChildren = ebmlChildren(buffer, segment.headerEnd, segment.end);
  if (!segmentChildren) return 'the WebM Segment is malformed';
  const tracks = segmentChildren.find((c) => c.id === TRACKS);
  if (!tracks) return 'the WebM file has no Tracks';
  const entries = ebmlChildren(buffer, tracks.headerEnd, tracks.end);
  if (!entries) return 'the WebM Tracks are malformed';
  let hasVideo = false;
  for (const entry of entries.filter((c) => c.id === TRACK_ENTRY)) {
    const fields = ebmlChildren(buffer, entry.headerEnd, entry.end);
    if (!fields) return 'a WebM track entry is malformed';
    const typeField = fields.find((c) => c.id === TRACK_TYPE);
    const codecField = fields.find((c) => c.id === CODEC_ID);
    const trackType = typeField && typeField.end > typeField.headerEnd ? buffer[typeField.headerEnd] : 0;
    const codec = codecField ? buffer.subarray(codecField.headerEnd, codecField.end).toString('latin1') : '';
    if (trackType === 1) {
      if (!codec.startsWith('V_')) return 'the WebM video track has no video codec';
      hasVideo = true;
    }
  }
  if (!hasVideo) return 'the WebM file has no video track';
  return null;
}

// ---------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------

const RISKY_NAME_PARTS = new Set([
  'php', 'php3', 'php4', 'php5', 'phtml', 'phar', 'html', 'htm', 'xhtml', 'shtml', 'xml', 'svg', 'svgz', 'js', 'mjs', 'cjs',
  'exe', 'dll', 'com', 'bat', 'cmd', 'ps1', 'sh', 'bash', 'jsp', 'asp', 'aspx', 'cgi', 'pl', 'py', 'rb', 'jar', 'vbs', 'hta',
]);
const EXTENSIONS: Record<VideoMimeType, string[]> = { 'video/mp4': ['mp4', 'm4v'], 'video/webm': ['webm'] };
const DECLARED_TYPES: Record<VideoMimeType, string[]> = {
  'video/mp4': ['video/mp4', 'video/x-m4v'],
  'video/webm': ['video/webm'],
};

/** Checks the uploaded name: no path parts, the right extension for the content, no risky inner extension. */
export function checkVideoFileName(name: string, mime: VideoMimeType): string | null {
  if (!name || /[/\\\0]/.test(name) || name.includes('..')) return 'the file name is not allowed';
  const parts = name.toLowerCase().split('.');
  if (parts.length < 2) return 'the file name needs a video extension';
  const ext = parts[parts.length - 1]!;
  if (!EXTENSIONS[mime].includes(ext)) return `a ${mime} file must end in .${EXTENSIONS[mime].join(' or .')}`;
  for (const inner of parts.slice(1, -1)) {
    if (RISKY_NAME_PARTS.has(inner.trim())) return 'the file name has a second, unsafe extension';
  }
  return null;
}

/** The browser's declared type must fit the content (an empty or generic type counts as "not declared"). */
export function checkDeclaredVideoType(declared: string | undefined, mime: VideoMimeType): string | null {
  const type = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  if (!type || type === 'application/octet-stream') return null;
  return DECLARED_TYPES[mime].includes(type) ? null : `the declared type "${type}" does not match the ${mime} content`;
}

/** Full content check of a buffer that `sniffVideo` recognised. */
export function validateVideo(buffer: Buffer): VideoCheckResult {
  const mime = sniffVideo(buffer);
  if (!mime) return { ok: false, reason: 'the file is not MP4 or WebM video' };
  const problem = (mime === 'video/mp4' ? validateMp4Video(buffer) : validateWebm(buffer)) ?? hasPolyglotMarkers(buffer);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, mime, ext: mime === 'video/mp4' ? 'mp4' : 'webm' };
}
