/**
 * @module services/media/upload-headers.ts
 * @description Response headers for files served from `/uploads` (SEC-009): uploads are
 * visitor-supplied content on the site's own origin, so they must never be sniffed into
 * another type or run as a page. PDFs keep opening inline in the browser viewer (a
 * `sandbox` CSP or `attachment` disposition would break that; forcing downloads is an
 * owner decision), images get a sandbox CSP, audio stays playable.
 */

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'webp', 'gif', 'avif', 'svg']);

/** Headers to set when serving the upload at `filePath` (name or path; only the extension is read). */
export function uploadResponseHeaders(filePath: string): Record<string, string> {
  const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' };
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf') {
    headers['Content-Disposition'] = 'inline';
  } else if (IMAGE_EXTENSIONS.has(ext)) {
    headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
  }
  return headers;
}
