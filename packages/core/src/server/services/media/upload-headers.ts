/**
 * @module services/media/upload-headers.ts
 * @description Response headers for files served from `/uploads` (SEC-009): uploads are
 * visitor-supplied content on the site's own origin, so they must never be sniffed into
 * another type or run as a page. PDFs keep opening inline in the browser viewer (a
 * `sandbox` CSP or `attachment` disposition would break that; forcing downloads is an
 * owner decision), images get a sandbox CSP, audio stays playable.
 */

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'webp', 'gif', 'avif', 'svg', 'svgz']);

/** Extension of the last path segment, lower-cased; '' when the name has none. */
function extensionOf(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Headers to set when serving the upload at `filePath` (name or path; only the extension is read). */
export function uploadResponseHeaders(filePath: string): Record<string, string> {
  const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' };
  const ext = extensionOf(filePath);
  const disposition = storageContentDisposition(filePath);
  if (disposition) headers['Content-Disposition'] = disposition;
  if (ext !== 'pdf' && IMAGE_EXTENSIONS.has(ext)) {
    headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
  }
  return headers;
}

/**
 * Content-Disposition for an upload stored on object storage (S3/Blob), where Mayo cannot set
 * response headers per request: PDFs open inline in the viewer, SVG downloads on a direct visit
 * (an <img> still shows it; a top-level navigation must never run it as a page on the storage
 * origin, which has no sandbox CSP). Null means the storage default is fine. `nosniff` and the
 * sandbox CSP cannot be set as S3 object metadata; a CDN in front of the bucket must add them
 * (docs: media storage), which is why the content type is always stored explicitly.
 */
export function storageContentDisposition(filePath: string): string | null {
  const ext = extensionOf(filePath);
  if (ext === 'pdf') return 'inline';
  if (ext === 'svg' || ext === 'svgz') return 'attachment';
  return null;
}
