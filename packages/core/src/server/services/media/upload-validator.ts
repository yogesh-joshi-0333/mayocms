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

const PDF_ACTIONS = [
  'JavaScript', 'JS', 'Launch', 'OpenAction', 'AA', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia',
  'XFA', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE', 'Rendition', 'Sound', 'Movie',
];

/** Names of risky PDF action keys found in the raw bytes (also catches #xx hex-escaped names). */
export function findPdfActions(buffer: Buffer): string[] {
  const text = buffer.toString('latin1').replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  return PDF_ACTIONS.filter((key) => new RegExp(`/${key}(?![A-Za-z0-9])`).test(text));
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
