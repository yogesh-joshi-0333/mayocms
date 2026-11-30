/**
 * Picks readable text for a brand-coloured background (WCAG 2.2 contrast formula), so any
 * colour a site owner chooses keeps buttons and badges legible. Shared by the admin and themes.
 */

const DARK = '#0f172a';
const LIGHT = '#ffffff';

function luminance(hex: string): number | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.replace(/./g, (c) => c + c) : m[1]!;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a) ?? 0;
  const lb = luminance(b) ?? 0;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** White or dark slate, whichever contrasts more with `background`. */
export function readableTextColor(background: string | null | undefined): string {
  const bg = background && luminance(background) !== null ? background : '#2563eb';
  return contrastRatio(bg, LIGHT) >= contrastRatio(bg, DARK) ? LIGHT : DARK;
}

/** Inline style for an element filled with the brand colour. */
export function brandStyle(color: string | null | undefined): { backgroundColor: string; color: string } {
  const bg = color || '#2563eb';
  return { backgroundColor: bg, color: readableTextColor(bg) };
}

/** Darkens (or, on dark backgrounds, lightens) `color` until it reaches `min` contrast on `background`. */
export function ensureContrast(color: string | null | undefined, background = '#ffffff', min = 4.5): string {
  const m = /^#?([0-9a-f]{6})$/i.exec((color ?? '').trim());
  if (!m) return '#1d4ed8';
  let [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as [number, number, number];
  const target = (luminance(background) ?? 1) > 0.5 ? 0 : 255;
  const hex = () => `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
  for (let step = 0; step < 20 && contrastRatio(hex(), background) < min; step++) {
    [r, g, b] = [r, g, b].map((c) => c + (target - c) * 0.1) as [number, number, number];
  }
  return hex();
}

/**
 * Style for an accent that is one colour ("#7c3aed") or a two-colour mix ("#7c3aed,#0e7490",
 * drawn as a gradient). Text is white or dark, whichever stays most readable across both colours.
 */
export function accentStyle(value: string | null | undefined): {
  backgroundColor: string;
  backgroundImage?: string;
  color: string;
} {
  const valid = (c: string | undefined): c is string => !!c && /^#[0-9a-f]{6}$/i.test(c);
  const [first, second] = String(value ?? '').split(',').map((c) => c.trim());
  const a = valid(first) ? first : '#111113';
  if (!valid(second)) return { backgroundColor: a, color: readableTextColor(a) };
  const worst = (text: string) => Math.min(contrastRatio(a, text), contrastRatio(second, text));
  return {
    backgroundColor: a,
    backgroundImage: `linear-gradient(135deg, ${a}, ${second})`,
    color: worst(LIGHT) >= worst(DARK) ? LIGHT : DARK,
  };
}
