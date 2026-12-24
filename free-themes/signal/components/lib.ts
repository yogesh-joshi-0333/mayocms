// Helpers for the Signal theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Signal's own accent and the agency parts (contact page, client quotes). Themes may import only
// `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPost } from 'mayocms/theme';
import { accentTokensFor, topTerms, type Viewer } from './shared/kit';
import { toQuotes, type Quote } from './shared/quotes';

export * from './shared/kit';
export { toQuotes, type Quote };

/** Signal's own accent (violet), used while the site keeps Mayo's out-of-the-box primary colour. */
const VIOLET = '#6d28d9';

/**
 * Accent custom properties, checked against Signal's surface colours (#f4f3f8 light, #1b1922 dark: the
 * hero, cards and contact band). They are the harder case, so the accent also passes on the page
 * backgrounds (#ffffff, #0f0e14).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, VIOLET, { light: '#f4f3f8', dark: '#1b1922' });
}

/** Up to `n` categories with the most posts (ties by name): the type filters above the case studies. */
export const topTypes = topTerms;

/** Address of the published page `contact` (the "Start a project" target), or null when there is none. */
export async function contactHref(viewer?: Viewer): Promise<string | null> {
  const page = await getPost('page', 'contact', viewer);
  return page ? page.url : null;
}

export async function getQuotes(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
