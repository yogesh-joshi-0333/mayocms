// Helpers for the Keystone theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Keystone's own accent and the local service parts (phone, quote page, services, areas, questions, reviews).
// Themes may import only `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPost, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuotes, type Quote } from './shared/quotes';
import { phoneOf, toAreas, toQuestions, toServices, type Phone, type Question, type Service } from './service';

export * from './shared/kit';
export { phoneOf, toAreas, toQuestions, toQuotes, toServices, type Phone, type Question, type Quote, type Service };

/** Keystone's own accent (a deep green), used while the site keeps Mayo's out-of-the-box primary colour. */
const GREEN = '#1d6b45';

/**
 * Accent custom properties, checked against Keystone's surface colours (#edf3ef light, #17201b dark: the
 * hero, the service cards and the call band). They are the harder case, so the accent also passes on the
 * page backgrounds (#ffffff, #0e1411).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, GREEN, { light: '#edf3ef', dark: '#17201b' });
}

/** The phone number for the "Call" buttons, read from the published `contact` page. */
export async function getPhone(viewer?: Viewer): Promise<Phone | null> {
  const page = await getPost('page', 'contact', viewer);
  return page && !page.locked ? phoneOf(page.blocks) : null;
}

/**
 * The "Get a quote" page: the published `quote` page, or else the `contact` page (a fresh install has
 * one). Null when the site has neither.
 */
export async function getQuotePage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await getPost('page', 'quote', viewer)) ?? (await getPost('page', 'contact', viewer));
}

export async function getServicesPage(viewer?: Viewer): Promise<{ page: ThemePost; services: Service[] } | null> {
  const page = await getPost('page', 'services', viewer);
  return page && !page.locked ? { page, services: toServices(page.blocks) } : null;
}

export async function getAreasPage(viewer?: Viewer): Promise<{ page: ThemePost; areas: string[] } | null> {
  const page = await getPost('page', 'areas', viewer);
  return page && !page.locked ? { page, areas: toAreas(page.blocks) } : null;
}

/** Common questions from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}

/** Customer reviews from the same plugin, [] without it. */
export async function getReviews(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
