// Reads a normal post as a photograph or a photo story (Loupe photography theme). No Mayo imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   Shot details: lines "Label: value" with a known label, alone in their paragraph (one per line or
//   one per paragraph): Camera (or Body), Lens, Focal length (or Focal), Aperture (or F-stop), Shutter
//   (or Shutter speed, Exposure), ISO, Film, Place (or Location, Where), Taken (or Date taken, Shot on).
//   The theme shows them as a "Shot details" list next to the photo and hides those paragraphs in the
//   body. Any other paragraph (and a line with an unknown label) stays in the text as written.
//   Photos: the featured image and every image and gallery block, in order, without repeats: the
//   frames the lightbox (public/loupe/lightbox.js) steps through.

export interface ShotFact {
  label: string;
  value: string;
}

export interface Photo {
  src: string;
  alt: string;
}

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

/** Known labels (lower case) and how the theme shows them, in the order the list shows them. */
const LABELS: Record<string, string> = {
  camera: 'Camera',
  body: 'Camera',
  lens: 'Lens',
  'focal length': 'Focal length',
  focal: 'Focal length',
  aperture: 'Aperture',
  'f-stop': 'Aperture',
  shutter: 'Shutter',
  'shutter speed': 'Shutter',
  exposure: 'Shutter',
  iso: 'ISO',
  film: 'Film',
  place: 'Place',
  location: 'Place',
  where: 'Place',
  taken: 'Taken',
  'date taken': 'Taken',
  'shot on': 'Taken',
};
const ORDER = ['Camera', 'Lens', 'Focal length', 'Aperture', 'Shutter', 'ISO', 'Film', 'Place', 'Taken'];
const FACT = /^([\p{L} -]{2,20}?)\s*:\s*(.+)$/u;
const MAX_VALUE = 60;
const MAX_PHOTOS = 60;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function textOf(n: Node): string {
  if (typeof n.text === 'string') return n.text;
  return Array.isArray(n.content) ? n.content.filter(isNode).map(textOf).join('') : '';
}

/** The text lines of a paragraph, split at hard breaks. */
function linesOf(node: Node): string[] {
  const lines: string[] = [''];
  for (const c of Array.isArray(node.content) ? node.content.filter(isNode) : []) {
    if (c.type === 'hardBreak') lines.push('');
    else lines[lines.length - 1] += textOf(c);
  }
  return lines.map(clean).filter(Boolean);
}

/** One "Label: value" line with a known label, or null. */
export function parseShotFact(line: string): ShotFact | null {
  const m = FACT.exec(clean(line));
  if (!m) return null;
  const label = LABELS[m[1]!.toLowerCase().trim()];
  const value = clean(m[2]!);
  if (!label || !value) return null;
  return { label, value: value.slice(0, MAX_VALUE) };
}

/** True for a paragraph whose every line is a shot detail (the list shows those, so the body hides them). */
function isFactParagraph(b: Node): boolean {
  if (b.type !== 'paragraph') return false;
  const lines = linesOf(b);
  return lines.length > 0 && lines.every((l) => parseShotFact(l) !== null);
}

/** The shot details of a post's blocks, one per label (the first one written), in the theme's order. */
export function toShot(blocks: unknown): ShotFact[] {
  if (!Array.isArray(blocks)) return [];
  const found = new Map<string, string>();
  for (const block of blocks.filter(isNode)) {
    if (!isFactParagraph(block)) continue;
    for (const fact of linesOf(block).map(parseShotFact)) {
      if (fact && !found.has(fact.label)) found.set(fact.label, fact.value);
    }
  }
  return ORDER.filter((l) => found.has(l)).map((label) => ({ label, value: found.get(label)! }));
}

/** The blocks without the shot detail paragraphs (shown in the list instead). */
export function withoutShotParts<T>(blocks: T[]): T[] {
  return blocks.filter((b) => !isNode(b) || !isFactParagraph(b));
}

/** Only addresses on this site or http(s) images (S3 and CDN media) are photos; anything else (javascript:, data:) is not. */
function safeSrc(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return /^\/(?!\/)/.test(s) || /^https?:\/\//i.test(s) ? s : null;
}

/** The photos of a post: the featured image, then every image and gallery picture in order, no repeats. */
export function photosOf(featured: string | null | undefined, blocks: unknown): Photo[] {
  const out: Photo[] = [];
  const seen = new Set<string>();
  const add = (src: unknown, alt: unknown) => {
    const s = safeSrc(src);
    if (!s || seen.has(s) || out.length >= MAX_PHOTOS) return;
    seen.add(s);
    out.push({ src: s, alt: typeof alt === 'string' ? clean(alt) : '' });
  };
  add(featured, '');
  if (Array.isArray(blocks)) {
    for (const b of blocks.filter(isNode)) {
      const attrs = isNode(b.attrs) ? (b.attrs as { src?: unknown; alt?: unknown; images?: unknown }) : {};
      if (b.type === 'image') add(attrs.src, attrs.alt);
      if (b.type === 'gallery' && Array.isArray(attrs.images)) {
        for (const img of attrs.images.filter(isNode) as Array<{ url?: unknown; alt?: unknown }>) add(img.url, img.alt);
      }
    }
  }
  return out;
}

/** "12 photos" / "1 photo" for a card, or '' for a post with one photo or none. */
export function photoCount(photos: Photo[]): string {
  return photos.length > 1 ? `${photos.length} photos` : '';
}
