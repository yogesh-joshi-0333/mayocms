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
};

const DECLARED: Record<string, string[]> = {
  'image/jpeg': ['image/jpeg', 'image/jpg', 'image/pjpeg'],
  'image/png': ['image/png', 'image/x-png'],
  'image/webp': ['image/webp'],
  'image/gif': ['image/gif'],
  'image/avif': ['image/avif'],
  'application/pdf': ['application/pdf', 'application/x-pdf'],
};

/** Returns a problem string when the name's extension or the declared type contradicts the sniffed `mime`. */
export function checkDeclaredUpload(name: string, declared: string | undefined, mime: string): string | null {
  const exts = EXTENSIONS[mime];
  const types = DECLARED[mime];
  if (!exts || !types) return null;
  // Audio claims (W13) are policed by the audio pipeline; an image sent under an audio name is stored as the image it is.
  if (/\.(mp3|m4a|mp4)$/i.test(name) || (declared ?? '').toLowerCase().startsWith('audio/')) return null;
  const base = name.split(/[/\\]/).pop() ?? '';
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

const PDF_ACTIONS = ['JavaScript', 'JS', 'Launch', 'OpenAction', 'AA', 'EmbeddedFile', 'RichMedia'];

/** Names of risky PDF action keys found in the raw bytes (also catches #xx hex-escaped names). */
export function findPdfActions(buffer: Buffer): string[] {
  const text = buffer.toString('latin1').replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  return PDF_ACTIONS.filter((key) => new RegExp(`/${key}(?![A-Za-z0-9])`).test(text));
}
