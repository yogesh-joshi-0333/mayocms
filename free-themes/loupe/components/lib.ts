// Helpers for the Loupe photography theme: the shared kit (components/shared/kit.ts, from
// free-themes/_shared) plus Loupe's own accent and the photo parts (shot details, the photos of a post,
// the prints / booking page). Themes may import only `mayocms/theme`, `astro` and relative files.
import { getPost } from 'mayocms/theme';
import { accentTokensFor, topTerms, type Viewer } from './shared/kit';

export * from './shared/kit';
export * from './shot';

/** Loupe's own accent (a warm rust), used while the site keeps Mayo's out-of-the-box primary colour. */
const RUST = '#9a3412';

/**
 * Accent custom properties, checked against Loupe's surface colours (#f1eee9 light, #1a1918 dark: the
 * band and the shot details). They are the harder case, so the accent also passes on the page
 * backgrounds (#faf9f7, #0e0d0d).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, RUST, { light: '#f1eee9', dark: '#1a1918' });
}

/** Up to `n` categories with the most posts (ties by name): the collections above the photo grid. */
export const topCollections = topTerms;

/** The address names read as the prints / booking page ("Prints and sessions" band), in order. */
export const BAND_PAGES = ['prints', 'booking', 'book', 'contact'];

/** The first published page of BAND_PAGES the visitor may read, for the band at the foot of photo pages. */
export async function bandPage(viewer: Viewer) {
  for (const slug of BAND_PAGES) {
    const page = await getPost('page', slug, viewer);
    if (page && !page.locked) return page;
  }
  return null;
}
