// Helpers for the Signal theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Signal's own accent and the agency parts (contact page, client quotes). Themes may import only
// `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPost } from 'mayocms/theme';
import { accentTokensFor, topTerms, type Viewer } from './shared/kit';

export * from './shared/kit';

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

export interface Quote {
  quote: string;
  name: string;
  role: string | null;
}

/**
 * Client quotes from the free FAQ and Testimonials plugin (`mayo-faq`), when it is installed and active.
 * Anything that is not a list of { quote, name, role? } strings is ignored, so the section just disappears.
 */
export function toQuotes(data: unknown, limit = 3): Quote[] {
  if (!Array.isArray(data)) return [];
  const out: Quote[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const { quote, name, role } = item as Record<string, unknown>;
    if (typeof quote !== 'string' || !quote.trim() || typeof name !== 'string' || !name.trim()) continue;
    out.push({ quote: quote.trim(), name: name.trim(), role: typeof role === 'string' && role.trim() ? role.trim() : null });
    if (out.length >= limit) break;
  }
  return out;
}

export async function getQuotes(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
