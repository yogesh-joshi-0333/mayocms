// Helpers for the Press theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Press's own accent. Themes may import only `mayocms/theme`, `astro` and relative files.
import { accentTokensFor, topTerms } from './shared/kit';

export * from './shared/kit';

/** Press's own accent (crimson), used while the site keeps Mayo's out-of-the-box primary colour. */
const CRIMSON = '#b3123a';

/** Accent custom properties for Press's light (#ffffff) and dark (#121316) backgrounds. */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, CRIMSON, { light: '#ffffff', dark: '#121316' });
}

/** Up to `n` category sections for the home page: the categories with the most posts (ties by name). */
export const topSections = topTerms;
