// Helpers for the Ember theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Ember's own accent and the restaurant parts (menu, reservations, events, guest quotes). Themes may import
// only `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPluginPart, getPost, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuotes, type Quote } from './shared/quotes';
import { firstDishes, toMenu, type Dish, type MenuSection } from './menu';

export * from './shared/kit';
export { firstDishes, toMenu, toQuotes, type Dish, type MenuSection, type Quote };

/** Ember's own accent (terracotta), used while the site keeps Mayo's out-of-the-box primary colour. */
const TERRACOTTA = '#b4412a';

/**
 * Accent custom properties, checked against Ember's surface colours (#f6ece0 light, #221b16 dark: the hero,
 * the menu cards and the booking band). They are the harder case, so the accent also passes on the page
 * backgrounds (#fffaf4, #15110e).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, TERRACOTTA, { light: '#f6ece0', dark: '#221b16' });
}

/** The published page `menu` (null when missing or members-only for this visitor). */
export async function getMenuPage(viewer?: Viewer): Promise<ThemePost | null> {
  const page = await getPost('page', 'menu', viewer);
  return page && !page.locked ? page : null;
}

/** Address of the published page `reservations` (the "Book a table" target), or null when there is none. */
export async function reservationsHref(viewer?: Viewer): Promise<string | null> {
  const page = await getPost('page', 'reservations', viewer);
  return page ? page.url : null;
}

/** The published page `reservations` itself (its excerpt is the line in the booking band). */
export async function getReservations(viewer?: Viewer): Promise<ThemePost | null> {
  return getPost('page', 'reservations', viewer);
}

/** Coming events as HTML from the free Events Calendar plugin (`mayo-events`), or '' without it. */
export async function getEventsHtml(limit = 3): Promise<string> {
  return getPluginPart('mayo-events', 'upcoming', { limit });
}

export async function getQuotes(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
