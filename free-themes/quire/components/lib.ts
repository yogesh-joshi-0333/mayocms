// Helpers for the Quire theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Quire's own accent and the documentation parts (sidebar, reading order).
// Themes may import only `mayocms/theme`, `astro` and relative files.
import { getMenu, getPosts } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { placeOf, readingOrder, toSections, type DocLink, type Section } from './docs';

export * from './shared/kit';
export { headingAnchors, type HeadingAnchor } from './shared/anchors';
export { placeOf, readingOrder, toSections, type DocLink, type Section };

/** Quire's own accent (a deep violet), used while the site keeps Mayo's out-of-the-box primary colour. */
const VIOLET = '#5b3fd1';

/**
 * Accent custom properties, checked against Quire's surface colours (#f4f3fa light, #1a1926 dark: the
 * search hero, the sidebar and the section cards). They are the harder case, so the accent also passes
 * on the page backgrounds (#ffffff, #111018).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, VIOLET, { light: '#f4f3fa', dark: '#1a1926' });
}

/** The sidebar: the header menu, or else every published page (Settings → Menus sets the order). */
export async function getSections(viewer?: Viewer): Promise<Section[]> {
  const fromMenu = toSections(await getMenu('header'));
  if (fromMenu.length > 0) return fromMenu;
  return toSections([], await getPosts({ type: 'page', limit: 100, viewer }));
}
