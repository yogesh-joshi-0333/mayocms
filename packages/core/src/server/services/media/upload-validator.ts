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
  // An image or PDF sent under an audio name (W13) is stored as the content it is, under a
  // server-made name, so the audio name alone is not a mismatch. A declared audio type under
  // any other name still contradicts the content and is refused below. SVG is scriptable XML,
  // so it never gets that exemption: it must arrive as .svg / image/svg+xml.
  if (mime !== 'image/svg+xml' && /\.(mp3|m4a|mp4)$/i.test(name)) return null;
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
  'JavaScript', 'JS', 'Launch', 'OpenAction', 'AA', 'EmbeddedFile', 'EmbeddedFiles', 'EF', 'AF', 'RichMedia',
  'XFA', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE', 'Rendition', 'Sound', 'Movie',
];

const unescapePdfNames = (text: string) =>
  text.replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
const actionsIn = (text: string) =>
  PDF_ACTIONS.filter((key) => new RegExp(`/${key}(?![A-Za-z0-9])`).test(unescapePdfNames(text)));

// A compressed object stream (/Type /ObjStm, FlateDecode) hides whole dictionaries from a raw
// byte scan: /OpenAction and friends can sit inside one and never appear in the file as text.
// Inflate object streams (bounded, so a zip-bomb PDF cannot fill memory) and scan the result
// too. Only object streams can hide action dictionaries, so content/image/xref streams are not
// inflated: their bytes are drawn text or pixels, where an action word is not an action (and
// random pixel bytes would eventually spell a short key like /JS). Streams that cannot be
// checked are reported by pdfUnscannableReason instead.
//
// Finding the streams takes a small dictionary-aware scan, because the naive "search for the
// word stream, look back a little for the dictionary" is easy to walk around: a nested
// dictionary after /Filter, a dictionary longer than the look-back window, or the word
// "stream" inside an earlier string all hid the real stream from it. Here strings, hex strings
// and comments are skipped, each << >> dictionary is matched with its nesting, and a stream is
// only a dictionary followed by the stream keyword.
const MAX_PDF_STREAMS = 512;
const MAX_STREAM_INFLATED = 16 * 1024 * 1024;
const MAX_TOTAL_INFLATED = 64 * 1024 * 1024;
const MAX_DICT_DEPTH = 32;

interface PdfStreamScan {
  actions: string[];
  /** Why part of the file could not be scanned, or null when everything was checked. */
  unscannable: string | null;
}

/** Index just past a literal string starting at `at` (the opening paren), or -1 when unclosed. */
function skipLiteralString(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Index just past the dictionary starting at `at` (the opening <<), matching nested
 * dictionaries and skipping strings/comments inside, or -1 when it never closes.
 */
function skipDictionary(text: string, at: number): number {
  let depth = 0;
  let i = at;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '(') { const end = skipLiteralString(text, i); if (end === -1) return -1; i = end; continue; }
    if (c === '%') { const eol = text.indexOf('\n', i); i = eol === -1 ? text.length : eol + 1; continue; }
    if (c === '<' && text[i + 1] === '<') { if (++depth > MAX_DICT_DEPTH) return -1; i += 2; continue; }
    if (c === '<') { const close = text.indexOf('>', i + 1); if (close === -1) return -1; i = close + 1; continue; }
    if (c === '>' && text[i + 1] === '>') { i += 2; if (--depth === 0) return i; continue; }
    i++;
  }
  return -1;
}

/** Index just past an array starting at `at` (the opening bracket), or -1 when unclosed. */
function skipArray(text: string, at: number): number {
  let depth = 0;
  let i = at;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '(') { const end = skipLiteralString(text, i); if (end === -1) return -1; i = end; continue; }
    if (c === '%') { const eol = text.indexOf('\n', i); i = eol === -1 ? text.length : eol + 1; continue; }
    if (c === '<' && text[i + 1] === '<') { const end = skipDictionary(text, i); if (end === -1) return -1; i = end; continue; }
    if (c === '<') { const close = text.indexOf('>', i + 1); if (close === -1) return -1; i = close + 1; continue; }
    if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return i + 1;
    i++;
  }
  return -1;
}

const PDF_WHITESPACE = ' \t\r\n\f\0';
const skipPdfSpace = (text: string, at: number): number => {
  let i = at;
  for (;;) {
    while (i < text.length && PDF_WHITESPACE.includes(text[i]!)) i++;
    if (text[i] !== '%') return i;
    const eol = text.indexOf('\n', i);
    i = eol === -1 ? text.length : eol + 1;
  }
};

/** Index just past one PDF value starting at `at`, or -1 when it cannot be read. */
function skipPdfValue(text: string, at: number): number {
  const c = text[at];
  if (c === undefined) return -1;
  if (c === '(') return skipLiteralString(text, at);
  if (c === '[') return skipArray(text, at);
  if (c === '<') {
    if (text[at + 1] === '<') return skipDictionary(text, at);
    const close = text.indexOf('>', at + 1);
    return close === -1 ? -1 : close + 1;
  }
  if (c === '/') {
    let i = at + 1;
    while (i < text.length && !PDF_WHITESPACE.includes(text[i]!) && !'<>()[]{}/%'.includes(text[i]!)) i++;
    return i;
  }
  const word = /^[^\s<>()[\]{}/%]+/.exec(text.slice(at));
  if (!word) return -1;
  let i = at + word[0].length;
  // An indirect reference (6 0 R) is one value, not three.
  if (/^\d+$/.test(word[0])) {
    const gen = /^\s+(\d+)\s+R(?![A-Za-z0-9])/.exec(text.slice(i));
    if (gen) i += gen[0].length;
  }
  return i;
}

/**
 * Top-level entries of a dictionary, key to its raw values. Nested dictionaries and strings
 * are values, never keys, so a `/Filter` spelled inside one cannot stand in for the real
 * entry. Keys are name-unescaped; values stay raw for the caller to read strictly.
 */
function dictEntries(dict: string): { entries: Map<string, string[]>; complete: boolean } {
  const entries = new Map<string, string[]>();
  let i = skipPdfSpace(dict, 0);
  if (!dict.startsWith('<<', i)) return { entries, complete: false };
  i += 2;
  while (i < dict.length) {
    i = skipPdfSpace(dict, i);
    // Complete only when the closing >> is reached: stopping at a token that
    // cannot be read means later keys (/Filter, /DecodeParms) were not seen,
    // and treating them as absent would wave a packed stream through as plain.
    if (dict.startsWith('>>', i)) return { entries, complete: true };
    if (dict[i] !== '/') break;
    const keyEnd = skipPdfValue(dict, i);
    if (keyEnd === -1) break;
    const key = unescapePdfNames(dict.slice(i + 1, keyEnd));
    const valueAt = skipPdfSpace(dict, keyEnd);
    const valueEnd = skipPdfValue(dict, valueAt);
    if (valueEnd === -1) break;
    const values = entries.get(key) ?? [];
    values.push(dict.slice(valueAt, valueEnd));
    entries.set(key, values);
    i = valueEnd;
  }
  return { entries, complete: false };
}

/** The values inside an array literal, or null when it cannot be read as plain values. */
function arrayValues(value: string): string[] | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1);
  const values: string[] = [];
  let i = 0;
  while ((i = skipPdfSpace(inner, i)) < inner.length) {
    const end = skipPdfValue(inner, i);
    if (end === -1) return null;
    values.push(inner.slice(i, end));
    i = end;
  }
  return values;
}

/**
 * Filter names from a stream dictionary: /Filter /FlateDecode or /Filter [/A /B].
 * Null when a /Filter entry is present but is not a plain name list — an indirect
 * reference (`/Filter 6 0 R`), an empty list, a duplicate key — because then the
 * dictionary does not say how the stream bytes are packed, and guessing "plain"
 * would wave a compressed object stream through unscanned.
 */
function streamFilters(entries: Map<string, string[]>): string[] | null {
  const values = entries.get('Filter');
  if (!values) return [];
  if (values.length !== 1) return null;
  const value = values[0]!.trim();
  if (value.startsWith('/')) return [unescapePdfNames(value.slice(1))];
  const items = arrayValues(value);
  if (!items || items.length === 0 || items.some((item) => !item.startsWith('/'))) return null;
  return items.map((item) => unescapePdfNames(item.slice(1)));
}

/**
 * Why a FlateDecode object stream's decode parameters cannot be checked, or null.
 * An indirect /DecodeParms (or an indirect /Predictor inside a direct one) can carry
 * predictor rows the dictionary does not show; direct null and Predictor 1 are plain.
 */
function decodeParmsProblem(entries: Map<string, string[]>): string | null {
  const values = entries.get('DecodeParms');
  if (!values) return null;
  if (values.length !== 1) return 'an object stream uses decode parameters Mayo cannot check';
  const value = values[0]!.trim();
  if (value === 'null') return null;
  const parms = value.startsWith('[') ? arrayValues(value) : [value];
  if (!parms) return 'an object stream uses decode parameters Mayo cannot check';
  for (const parm of parms) {
    if (parm === 'null') continue;
    if (!parm.startsWith('<<')) return 'an object stream uses decode parameters Mayo cannot check';
    const parsed = dictEntries(parm);
    if (!parsed.complete) return 'an object stream uses decode parameters Mayo cannot check';
    const predictor = parsed.entries.get('Predictor');
    if (!predictor) {
      if (/\/Predictor(?![A-Za-z0-9])/.test(unescapePdfNames(parm))) {
        return 'an object stream uses predictor rows Mayo cannot check';
      }
      continue;
    }
    if (predictor.length !== 1 || !/^\d+$/.test(predictor[0]!.trim()) || Number(predictor[0]) > 1) {
      return 'an object stream uses predictor rows Mayo cannot check';
    }
  }
  return null;
}

function scanPdfStreams(buffer: Buffer): PdfStreamScan {
  const text = buffer.toString('latin1');
  const found = new Set(actionsIn(text));
  let unscannable: string | null = null;
  let total = 0;
  let streams = 0;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    // An unclosed string, hex string or dictionary must not end the scan: a reader follows
    // the cross-reference table to later objects, so an object stream after the damage is
    // still read. Step past the opener and keep scanning.
    if (c === '(') { const end = skipLiteralString(text, i); i = end === -1 ? i + 1 : end; continue; }
    if (c === '%') { const eol = text.indexOf('\n', i); i = eol === -1 ? text.length : eol + 1; continue; }
    if (c !== '<' || text[i + 1] !== '<') {
      if (c === '<') { const close = text.indexOf('>', i + 1); i = close === -1 ? i + 1 : close + 1; continue; }
      i++;
      continue;
    }
    const dictEnd = skipDictionary(text, i);
    if (dictEnd === -1) { i += 2; continue; }
    const dict = unescapePdfNames(text.slice(i, dictEnd));
    const { entries, complete: dictComplete } = dictEntries(text.slice(i, dictEnd));
    i = dictEnd;
    // A stream is a dictionary, then whitespace/comments, then the stream keyword and an
    // end-of-line. Anything else is an ordinary dictionary.
    let j = i;
    for (;;) {
      while (j < text.length && ' \t\r\n\f\0'.includes(text[j]!)) j++;
      if (text[j] === '%') { const eol = text.indexOf('\n', j); j = eol === -1 ? text.length : eol + 1; continue; }
      break;
    }
    if (!text.startsWith('stream', j)) continue;
    let dataStart = j + 6;
    if (text.startsWith('\r\n', dataStart)) dataStart += 2;
    else if (text[dataStart] === '\n' || text[dataStart] === '\r') dataStart += 1;
    else continue; // "stream" as part of a longer word, not the keyword
    // The data ends at /Length when that lands on endstream (as a reader reads it), else at
    // the endstream marker (some producers write a wrong /Length and readers recover that way).
    let dataEnd = -1;
    let resume = -1;
    const lengthValues = entries.get('Length');
    const length = lengthValues?.length === 1 && /^\d+$/.test(lengthValues[0]!.trim()) ? lengthValues[0]!.trim() : null;
    if (length) {
      const end = dataStart + Number(length);
      let k = end;
      if (text.startsWith('\r\n', k)) k += 2;
      else if (text[k] === '\n' || text[k] === '\r') k += 1;
      if (end <= text.length && text.startsWith('endstream', k)) { dataEnd = end; resume = k + 9; }
    }
    if (dataEnd === -1) {
      const end = text.indexOf('endstream', dataStart);
      if (end === -1) { unscannable ??= 'a stream has no end marker'; break; }
      dataEnd = end;
      resume = end + 9;
      if (dataEnd > dataStart && text[dataEnd - 1] === '\n') dataEnd--;
      if (dataEnd > dataStart && text[dataEnd - 1] === '\r') dataEnd--;
    }
    i = resume;
    if (++streams > MAX_PDF_STREAMS) { unscannable ??= `more than ${MAX_PDF_STREAMS} streams`; break; }
    // An object stream by type, or by shape (/N and /First are its required keys) when a
    // producer omitted /Type: either way its dictionaries must be readable.
    const isObjectStream =
      /\/ObjStm(?![A-Za-z0-9])/.test(dict) ||
      (/\/N(?![A-Za-z0-9])\s+\d+/.test(dict) && /\/First(?![A-Za-z0-9])\s+\d+/.test(dict));
    if (!isObjectStream) continue;
    if (
      !dictComplete ||
      (/\/Filter(?![A-Za-z0-9])/.test(dict) && !entries.has('Filter')) ||
      (/\/DecodeParms(?![A-Za-z0-9])/.test(dict) && !entries.has('DecodeParms'))
    ) {
      // The dictionary could not be read to its end, or a packing key is
      // spelled in it but was not parsed: how the bytes are packed is not
      // known, so the stream must not pass as stored plain.
      unscannable ??= 'an object stream uses a compression Mayo cannot open';
      continue;
    }
    const filters = streamFilters(entries);
    if (filters === null) {
      // A /Filter is present but not a plain name list (an indirect reference
      // is the usual case): how the bytes are packed is not in this
      // dictionary, so the stream cannot be checked and must not pass as plain.
      unscannable ??= 'an object stream uses a compression Mayo cannot open';
      continue;
    }
    if (filters.length === 0) continue; // stored plain: the raw scan already saw its dictionaries
    if (filters.length !== 1 || (filters[0] !== 'FlateDecode' && filters[0] !== 'Fl')) {
      unscannable ??= 'an object stream uses a compression Mayo cannot open';
      continue;
    }
    // Predictor rows rewrite every row of the inflated bytes, so action names can be split
    // across rows; such an object stream cannot be checked by scanning the inflated text.
    const parmsProblem = decodeParmsProblem(entries);
    if (parmsProblem) {
      unscannable ??= parmsProblem;
      continue;
    }
    const data = buffer.subarray(dataStart, dataEnd);
    let inflated: Buffer;
    try {
      inflated = inflateSync(data, { maxOutputLength: MAX_STREAM_INFLATED });
    } catch {
      try {
        inflated = inflateRawSync(data, { maxOutputLength: MAX_STREAM_INFLATED });
      } catch {
        unscannable ??= 'a compressed object stream cannot be opened';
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
 * and inside compressed (FlateDecode) object streams.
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
      // An internal subset ([ ... ]) can hold '>' of its own; it ends at ']>'. Entities in
      // it are refused later by the sanitizer, never expanded here.
      const subset = text.indexOf('[');
      const plain = text.indexOf('>');
      if (subset !== -1 && (plain === -1 || subset < plain)) {
        const end = text.indexOf(']>', subset);
        if (end === -1) return false;
        text = text.slice(end + 2);
      } else {
        if (plain === -1) return false;
        text = text.slice(plain + 1);
      }
    } else {
      break;
    }
  }
  // A plain, self-closing or namespace-prefixed root; the sanitizer rebuilds it either way.
  return /^<(?:[A-Za-z][\w.-]*:)?svg[\s/>]/i.test(text);
}
