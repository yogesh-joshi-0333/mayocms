// Helpers for the Margin theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Margin's own accent. Themes may import only `mayocms/theme`, `astro` and relative files.
import { accentTokensFor } from './shared/kit';

export * from './shared/kit';

/** Margin's own accent (ink red), used while the site keeps Mayo's out-of-the-box primary colour. */
const INK = '#b4432a';

/** Accent custom properties for Margin's light (#fbfaf7) and dark (#16171a) backgrounds. */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, INK, { light: '#fbfaf7', dark: '#16171a' });
}
