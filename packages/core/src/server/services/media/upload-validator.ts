/**
 * @module services/media/upload-validator.ts
 * @description Content-vs-claim checks for image and PDF uploads (MED-VAL-001): the declared MIME type and file
 * extension must agree with the sniffed content, and PDFs carrying active content actions are refused.
 */

const EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg', 'jpe', 'jfif'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/avif': ['avif'],
  'application/pdf': ['pdf'],
  'image/svg+xml': ['svg'],
};

const DECLARED: Record<string, string[]> = {
  'image/jpeg': ['image/jpeg', 'image/jpg', 'image/pjpeg'],
  'image/png': ['image/png', 'image/x-png'],
  'image/webp': ['image/webp'],
  'image/gif': ['image/gif'],
  'image/avif': ['image/avif'],
  'application/pdf': ['application/pdf', 'application/x-pdf'],
  'image/svg+xml': ['image/svg+xml'],
};

// Inner extensions that must never hide inside an upload name (`shell.php.jpg`), mirroring the audio check.
const RISKY_INNER_EXTENSIONS = new Set([
  'php', 'php3', 'php4', 'php5', 'phtml', 'phar', 'html', 'htm', 'xhtml', 'shtml', 'xml', 'svg', 'svgz', 'js', 'mjs', 'cjs',
  'exe', 'dll', 'com', 'bat', 'cmd', 'ps1', 'sh', 'bash', 'jsp', 'asp', 'aspx', 'cgi', 'pl', 'py', 'rb', 'jar', 'vbs', 'hta',
]);

/** Returns a problem string when the name's extension or the declared type contradicts the sniffed `mime`. */
export function checkDeclaredUpload(name: string, declared: string | undefined, mime: string): string | null {
  const exts = EXTENSIONS[mime];
  const types = DECLARED[mime];
  if (!exts || !types) return null;
  // Audio claims (W13) are policed by the audio pipeline; an image sent under an audio name is stored as the image it is.
  // SVG is scriptable XML, so it never gets that exemption: it must arrive as .svg / image/svg+xml.
  if (mime !== 'image/svg+xml' && (/\.(mp3|m4a|mp4)$/i.test(name) || (declared ?? '').toLowerCase().startsWith('audio/'))) return null;
  const base = name.split(/[/\\]/).pop() ?? '';
  const parts = base.toLowerCase().split('.');
  for (const inner of parts.slice(1, -1)) {
    if (RISKY_INNER_EXTENSIONS.has(inner.trim())) return 'the file name has a second, unsafe extension';
  }
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    const ext = base.slice(dot + 1).toLowerCase();
    if (!exts.includes(ext)) return `the extension .${ext} does not match the ${mime} content`;
  }
  const type = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  if (type && type !== 'application/octet-stream' && !types.includes(type)) {
    return `the declared type "${type}" does not match the ${mime} content`;
  }
  return null;
}

import { inflateRawSync, inflateSync } from 'node:zlib';

const PDF_ACTIONS = [
  'JavaScript', 'JS', 'Launch', 'OpenAction', 'AA', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia',
  'XFA', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE', 'Rendition', 'Sound', 'Movie',
];

const unescapePdfNames = (text: string) =>
  text.replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
const actionsIn = (text: string) =>
  PDF_ACTIONS.filter((key) => new RegExp(`/${key}(?![A-Za-z0-9])`).test(unescapePdfNames(text)));

// A compressed object stream (/Type /ObjStm, FlateDecode) hides whole dictionaries from a raw
// byte scan: /OpenAction and friends can sit inside one and never appear in the file as text.
// Inflate every FlateDecode stream (bounded, so a zip-bomb PDF cannot fill memory) and scan the
// result too. Streams that cannot be checked are reported by pdfUnscannableReason instead.
const MAX_PDF_STREAMS = 512;
const MAX_STREAM_INFLATED = 16 * 1024 * 1024;
const MAX_TOTAL_INFLATED = 64 * 1024 * 1024;

interface PdfStreamScan {
  actions: string[];
  /** Why part of the file could not be scanned, or null when everything was checked. */
  unscannable: string | null;
}

function scanPdfStreams(buffer: Buffer): PdfStreamScan {
  const found = new Set(actionsIn(buffer.toString('latin1')));
  let unscannable: string | null = null;
  let total = 0;
  let streams = 0;
  let at = 0;
  for (;;) {
    const start = buffer.indexOf('stream', at);
    if (start === -1) break;
    // 'endstream' contains 'stream': only a keyword on its own opens a stream.
    if (buffer.subarray(Math.max(0, start - 3), start).toString('latin1') === 'end') { at = start + 6; continue; }
    let dataStart = start + 6;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;
    const end = buffer.indexOf('endstream', dataStart);
    if (end === -1) { unscannable ??= 'a stream has no end marker'; break; }
    at = end + 9;
    if (++streams > MAX_PDF_STREAMS) { unscannable ??= `more than ${MAX_PDF_STREAMS} streams`; break; }
    // The dictionary right before the stream says how it is packed.
    const dict = buffer.subarray(Math.max(0, start - 2048), start).toString('latin1');
    const dictAt = dict.lastIndexOf('<<');
    const head = unescapePdfNames(dictAt === -1 ? dict : dict.slice(dictAt));
    const isObjectStream = /\/ObjStm(?![A-Za-z0-9])/.test(head);
    const flate = /\/(?:FlateDecode|Fl)(?![A-Za-z0-9])/.test(head);
    if (!flate) {
      // Only object streams can hide action dictionaries; image/content streams cannot.
      if (isObjectStream && /\/Filter(?![A-Za-z0-9])/.test(head)) {
        unscannable ??= 'an object stream uses a compression Mayo cannot open';
      }
      continue;
    }
    let data = buffer.subarray(dataStart, end);
    if (data.length > 0 && data[data.length - 1] === 0x0a) data = data.subarray(0, -1);
    if (data.length > 0 && data[data.length - 1] === 0x0d) data = data.subarray(0, -1);
    let inflated: Buffer;
    try {
      inflated = inflateSync(data, { maxOutputLength: MAX_STREAM_INFLATED });
    } catch {
      try {
        inflated = inflateRawSync(data, { maxOutputLength: MAX_STREAM_INFLATED });
      } catch {
        if (isObjectStream) unscannable ??= 'a compressed object stream cannot be opened';
        continue;
      }
    }
    total += inflated.length;
    if (total > MAX_TOTAL_INFLATED) { unscannable ??= 'compressed streams unpack to more than 64 MB'; break; }
    for (const key of actionsIn(inflated.toString('latin1'))) found.add(key);
  }
  return { actions: PDF_ACTIONS.filter((k) => found.has(k)), unscannable };
}

/**
 * Names of risky PDF action keys found in the raw bytes (also catches #xx hex-escaped names)
 * and inside compressed (FlateDecode) streams, object streams included.
 */
export function findPdfActions(buffer: Buffer): string[] {
  return scanPdfStreams(buffer).actions;
}

/** Actions plus unscannable reason from one pass over the streams (the upload path uses this). */
export function scanPdfActiveContent(buffer: Buffer): PdfStreamScan {
  return scanPdfStreams(buffer);
}

/** Why part of this PDF could not be scanned for active content, or null when it was fully checked. */
export function pdfUnscannableReason(buffer: Buffer): string | null {
  return scanPdfStreams(buffer).unscannable;
}

/** True when bytes follow the last `%%EOF` (an appended payload) or the marker is missing entirely. */
export function pdfHasTrailingData(buffer: Buffer): boolean {
  const marker = Buffer.from('%%EOF', 'latin1');
  const at = buffer.lastIndexOf(marker);
  if (at === -1) return true;
  const rest = buffer.subarray(at + marker.length);
  for (const byte of rest) {
    if (byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d && byte !== 0x20) return true;
  }
  return false;
}

/**
 * True when the content is an SVG document (optional BOM, XML prolog, comments, doctype).
 * SVG is scriptable XML, so it is accepted sanitized-only (svg-sanitizer.ts rebuilds it
 * from an allow-list); this sniff routes it there and keeps it out of every other path.
 */
export function looksLikeSvg(buffer: Buffer): boolean {
  let text = buffer.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '');
  for (;;) {
    text = text.replace(/^\s+/, '');
    if (text.startsWith('<?')) {
      const end = text.indexOf('?>');
      if (end === -1) return false;
      text = text.slice(end + 2);
    } else if (text.startsWith('<!--')) {
      const end = text.indexOf('-->');
      if (end === -1) return false;
      text = text.slice(end + 3);
    } else if (/^<!doctype/i.test(text)) {
      const end = text.indexOf('>');
      if (end === -1) return false;
      text = text.slice(end + 1);
    } else {
      break;
    }
  }
  return /^<svg[\s>]/i.test(text);
}
