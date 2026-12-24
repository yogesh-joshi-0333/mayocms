/**
 * @module services/media/audio-validator.ts
 * @description Strict content checks for audio uploads (W13): MP3 (`audio/mpeg`) and MP4/M4A audio (`audio/mp4`).
 * The file is parsed, never trusted by its name or the browser's MIME type: an MP3 must be an optional ID3v2 tag
 * followed by a chain of consistent MPEG audio frames to the end of the file; an MP4 must be a well-formed ISO BMFF
 * box tree that starts with an audio-compatible `ftyp`, has one `moov` with at least one sound track (`soun`) and no
 * video track. Files that also carry HTML, script, PHP, SVG or a ZIP archive (polyglots) are refused. No transcoding.
 */

export type AudioMimeType = 'audio/mpeg' | 'audio/mp4';

export type AudioCheckResult =
  | { ok: true; mime: AudioMimeType; ext: 'mp3' | 'm4a' }
  | { ok: false; reason: string };

/** Cheap first look: does the buffer start like one of the audio formats? (Full check: `validateAudio`.) */
export function sniffAudio(buffer: Buffer): AudioMimeType | null {
  if (buffer.length < 12) return null;
  if (buffer.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg';
  if (buffer[0] === 0xff && (buffer[1]! & 0xe0) === 0xe0) return 'audio/mpeg';
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  return null;
}

// ---------------------------------------------------------------------------
// Shared polyglot check
// ---------------------------------------------------------------------------

const MARKUP_MARKERS = ['<script', '<html', '<!doctype', '<?php', '<svg', '<iframe', '<body', '<object', '<embed'];

function hasPolyglotMarkers(buffer: Buffer): string | null {
  // Walk the "<" bytes and compare case-insensitively (no 50 MB string copies of a large file).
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
  // A ZIP archive's end record ("PK\x05\x06") sits in the last 64 KB of the file.
  const tail = buffer.subarray(Math.max(0, buffer.length - 65_557));
  if (tail.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) return 'the file carries a ZIP archive';
  return null;
}

// ---------------------------------------------------------------------------
// MP3
// ---------------------------------------------------------------------------

// kbit/s by [versionKey][layer][index]; versionKey 1 = MPEG-1, 2 = MPEG-2 and 2.5.
const BITRATES: Record<1 | 2, Record<1 | 2 | 3, number[]>> = {
  1: {
    1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  },
  2: {
    1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  },
};
const SAMPLE_RATES: Record<0 | 2 | 3, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

interface MpegFrame {
  length: number;
  version: number;
  layer: number;
  sampleRate: number;
}

/** Parses the 4-byte MPEG audio frame header at `offset`; null when it is not a valid header. */
export function parseMpegFrameHeader(buffer: Buffer, offset: number): MpegFrame | null {
  if (offset + 4 > buffer.length) return null;
  const b1 = buffer[offset + 1]!;
  const b2 = buffer[offset + 2]!;
  if (buffer[offset] !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const version = (b1 >> 3) & 0x03; // 0 = 2.5, 1 = reserved, 2 = MPEG-2, 3 = MPEG-1
  const layerBits = (b1 >> 1) & 0x03; // 1 = III, 2 = II, 3 = I
  const bitrateIndex = (b2 >> 4) & 0x0f;
  const rateIndex = (b2 >> 2) & 0x03;
  if (version === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const layer = 4 - layerBits;
  const bitrate = BITRATES[version === 3 ? 1 : 2][layer as 1 | 2 | 3][bitrateIndex]! * 1000;
  const sampleRate = SAMPLE_RATES[version as 0 | 2 | 3][rateIndex]!;
  const padding = (b2 >> 1) & 0x01;
  let length: number;
  if (layer === 1) length = (Math.floor((12 * bitrate) / sampleRate) + padding) * 4;
  else if (layer === 3 && version !== 3) length = Math.floor((72 * bitrate) / sampleRate) + padding;
  else length = Math.floor((144 * bitrate) / sampleRate) + padding;
  if (length < 4) return null;
  return { length, version, layer, sampleRate };
}

const MIN_MP3_FRAMES = 3;

function validateMp3(buffer: Buffer): string | null {
  let offset = 0;
  if (buffer.subarray(0, 3).toString('latin1') === 'ID3') {
    if (buffer.length < 10) return 'the ID3 tag is truncated';
    const major = buffer[3]!;
    if (major < 2 || major > 4 || buffer[4] === 0xff) return 'the ID3 tag has an unknown version';
    for (let i = 6; i < 10; i += 1) if (buffer[i]! & 0x80) return 'the ID3 tag size is not a valid syncsafe number';
    const size = (buffer[6]! << 21) | (buffer[7]! << 14) | (buffer[8]! << 7) | buffer[9]!;
    const footer = major === 4 && (buffer[5]! & 0x10) ? 10 : 0;
    offset = 10 + size + footer;
    if (offset >= buffer.length) return 'the ID3 tag runs past the end of the file (no audio)';
    // Some encoders pad a little past the declared tag size with zero bytes.
    let pad = 0;
    while (offset < buffer.length && buffer[offset] === 0 && pad < 4096) { offset += 1; pad += 1; }
  }

  let frames = 0;
  let first: MpegFrame | null = null;
  while (offset < buffer.length) {
    const frame = parseMpegFrameHeader(buffer, offset);
    if (!frame) break;
    if (first && (frame.version !== first.version || frame.layer !== first.layer || frame.sampleRate !== first.sampleRate)) {
      return 'the MPEG audio frames are not consistent';
    }
    first ??= frame;
    if (offset + frame.length > buffer.length) {
      // A cut-off last frame is common in real files; accept it only after a real chain of frames.
      if (frames < MIN_MP3_FRAMES) return 'the MPEG audio frames are truncated';
      offset = buffer.length;
      break;
    }
    frames += 1;
    offset += frame.length;
  }
  if (frames < MIN_MP3_FRAMES) return 'no valid chain of MPEG audio frames was found';
  if (offset === buffer.length) return null;

  // Allowed trailers after the last frame: an APEv2 tag and/or a 128-byte ID3v1 tag.
  let rest = buffer.subarray(offset);
  const apeAt = rest.indexOf('APETAGEX', 0, 'latin1');
  if (apeAt === 0) {
    if (rest.length < 32) return 'the APE tag is truncated';
    const apeSize = rest.readUInt32LE(12) + 32;
    if (apeSize > rest.length) return 'the APE tag is truncated';
    rest = rest.subarray(apeSize);
  }
  if (rest.length === 0) return null;
  if (rest.length === 128 && rest.subarray(0, 3).toString('latin1') === 'TAG') return null;
  return 'unexpected data after the MPEG audio frames';
}

// ---------------------------------------------------------------------------
// MP4 / M4A (ISO BMFF)
// ---------------------------------------------------------------------------

const AUDIO_BRANDS = new Set(['M4A ', 'M4B ', 'mp41', 'mp42', 'isom', 'dash']);
const TOP_LEVEL_BOXES = new Set([
  'ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'uuid', 'udta', 'meta', 'pdin', 'moof', 'mfra', 'sidx', 'styp', 'emsg', 'prft',
]);

interface Box {
  type: string;
  start: number; // payload start
  end: number; // box end (exclusive)
}

/** Lists the boxes in [from, to); null when a box is malformed or runs past its parent. */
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
      size = to - offset; // "to the end": only valid for the last box
    }
    if (size < header || offset + size > to) return null;
    boxes.push({ type, start: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function validateMp4(buffer: Buffer): string | null {
  const top = readBoxes(buffer, 0, buffer.length);
  if (!top) return 'the MP4 box structure is malformed or truncated';
  const ftyp = top[0];
  if (!ftyp || ftyp.type !== 'ftyp') return 'the MP4 file does not start with an ftyp box';
  if (ftyp.end - ftyp.start < 8 || (ftyp.end - ftyp.start) % 4 !== 0) return 'the ftyp box is malformed';
  const brands = [buffer.subarray(ftyp.start, ftyp.start + 4).toString('latin1')];
  for (let i = ftyp.start + 8; i + 4 <= ftyp.end; i += 4) brands.push(buffer.subarray(i, i + 4).toString('latin1'));
  if (!brands.some((b) => AUDIO_BRANDS.has(b))) return 'the MP4 file has no audio-compatible brand';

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
  if (!handlers.includes('soun')) return 'the MP4 file has no audio track';
  if (handlers.includes('vide')) return 'the MP4 file has a video track (only audio is accepted)';
  return null;
}

// ---------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------

const RISKY_NAME_PARTS = new Set([
  'php', 'php3', 'php4', 'php5', 'phtml', 'phar', 'html', 'htm', 'xhtml', 'shtml', 'xml', 'svg', 'svgz', 'js', 'mjs', 'cjs',
  'exe', 'dll', 'com', 'bat', 'cmd', 'ps1', 'sh', 'bash', 'jsp', 'asp', 'aspx', 'cgi', 'pl', 'py', 'rb', 'jar', 'vbs', 'hta',
]);
const EXTENSIONS: Record<AudioMimeType, string[]> = { 'audio/mpeg': ['mp3'], 'audio/mp4': ['m4a', 'mp4'] };
const DECLARED_TYPES: Record<AudioMimeType, string[]> = {
  'audio/mpeg': ['audio/mpeg', 'audio/mp3', 'audio/mpeg3', 'audio/x-mpeg', 'audio/x-mp3'],
  'audio/mp4': ['audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'video/mp4'],
};

/** Checks the uploaded name: no path parts, the right extension for the content, no risky inner extension. */
export function checkAudioFileName(name: string, mime: AudioMimeType): string | null {
  if (!name || /[/\\\0]/.test(name) || name.includes('..')) return 'the file name is not allowed';
  const parts = name.toLowerCase().split('.');
  if (parts.length < 2) return 'the file name needs an audio extension';
  const ext = parts[parts.length - 1]!;
  if (!EXTENSIONS[mime].includes(ext)) return `a ${mime} file must end in .${EXTENSIONS[mime].join(' or .')}`;
  for (const inner of parts.slice(1, -1)) {
    if (RISKY_NAME_PARTS.has(inner.trim())) return 'the file name has a second, unsafe extension';
  }
  return null;
}

/** The browser's declared type must fit the content (an empty or generic type counts as "not declared"). */
export function checkDeclaredAudioType(declared: string | undefined, mime: AudioMimeType): string | null {
  const type = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  if (!type || type === 'application/octet-stream') return null;
  return DECLARED_TYPES[mime].includes(type) ? null : `the declared type "${type}" does not match the ${mime} content`;
}

/** Full content check of a buffer that `sniffAudio` recognised. */
export function validateAudio(buffer: Buffer): AudioCheckResult {
  const mime = sniffAudio(buffer);
  if (!mime) return { ok: false, reason: 'the file is not MP3 or MP4 audio' };
  const problem = (mime === 'audio/mpeg' ? validateMp3(buffer) : validateMp4(buffer)) ?? hasPolyglotMarkers(buffer);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, mime, ext: mime === 'audio/mpeg' ? 'mp3' : 'm4a' };
}
