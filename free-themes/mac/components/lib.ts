// Helpers for the MAC theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus MAC's own
// accent and content lookups. Themes may import only `mayocms/theme`, `astro` and relative files.
import { ensureContrast, getPost, readableTextColor, type ModelRecord } from 'mayocms/theme';

export * from './shared/kit';

/** First non-empty value of a Model Builder record (or custom-field map) among `names`. */
export function field(record: ModelRecord | Record<string, unknown>, ...names: string[]): string {
  for (const name of names) {
    const v = (record as Record<string, unknown>)[name];
    if (v !== null && v !== undefined && typeof v !== 'object' && String(v).trim() !== '') return String(v);
  }
  return '';
}

/** Mayo's out-of-the-box primary colour: treated as "not chosen", so MAC keeps its lime. */
const MAYO_DEFAULT_COLOR = '#2563eb';
const LIME = { primary: '#99ea48', light: '#bae289', dark: '#99cf63', darker: '#77b248' };
const NIGHT = '#03070a';

/**
 * CSS custom properties for the accent. The template's lime is the fallback; a site colour
 * replaces it, with lighter/darker shades mixed from it and text colours picked for contrast.
 * Every value is #rrggbb from ensureContrast/readableTextColor or a fixed string, so it is safe in CSS.
 */
export function accentTokens(color: string | null | undefined): string {
  const custom = /^#[0-9a-f]{6}$/i.test(color ?? '') && color!.toLowerCase() !== MAYO_DEFAULT_COLOR;
  const primary = custom ? ensureContrast(color, '#ffffff', 1) : LIME.primary;
  const tokens = custom
    ? [
        `--color-primary:${primary}`,
        `--color-primary-light:color-mix(in srgb, ${primary} 55%, #fff)`,
        `--color-primary-dark:color-mix(in srgb, ${primary} 80%, #fff)`,
        `--color-primary-darker:${primary}`,
      ]
    : [];
  return [
    ...tokens,
    `--mac-on-primary:${readableTextColor(primary) === '#ffffff' ? '#ffffff' : '#010205'}`,
    // Accent used as text on the dark panels (large display text and icons: 3:1).
    `--mac-primary-on-dark:${ensureContrast(primary, NIGHT, 3)}`,
    // Accent used for small text and underlines on the light and dark page backgrounds.
    `--mac-accent-ink:${ensureContrast(primary, '#f4f4f4', 4.5)}`,
    `--mac-accent-ink-dark:${ensureContrast(primary, '#0d0f12', 4.5)}`,
  ].join(';');
}

/** Where "Get started" buttons go: the page `contact` when the site has one, else nowhere (hidden). */
export async function contactHref(): Promise<string | null> {
  return (await getPost('page', 'contact')) ? '/contact' : null;
}
