// Helpers for the Folio theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Folio's own accent. Themes may import only `mayocms/theme`, `astro` and relative files.
import { accentTokensFor, topTerms } from './shared/kit';

export * from './shared/kit';

/** Folio's own accent (teal), used while the site keeps Mayo's out-of-the-box primary colour. */
const TEAL = '#0f766e';

/** Accent custom properties for Folio's light (#ffffff) and dark (#101112) backgrounds. */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, TEAL, { light: '#ffffff', dark: '#101112' });
}

/** Up to `n` categories with the most posts (ties by name): the type filters above the work grid. */
export const topTypes = topTerms;
