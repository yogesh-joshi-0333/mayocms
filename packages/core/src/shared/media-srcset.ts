/**
 * @module shared/media-srcset.ts
 * @description Responsive `srcset` for images uploaded through Mayo's media library. Uploads are
 * stored as <id>.webp (≤1920 px) plus -med (800 px) and -large (1400 px) WebP versions next to it,
 * so any of those URLs can be turned into a srcset. Other URLs return null (rendered as-is).
 */

const UPLOAD = /^(.*\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-(?:med|large))?\.webp$/i;

export function mediaSrcset(src: string): { srcset: string; sizes: string } | null {
  const m = UPLOAD.exec(src);
  if (!m) return null;
  const [, dir, id] = m;
  return {
    srcset: `${dir}${id}-med.webp 800w, ${dir}${id}-large.webp 1400w, ${dir}${id}.webp 1920w`,
    sizes: '(max-width: 860px) 100vw, 860px',
  };
}
