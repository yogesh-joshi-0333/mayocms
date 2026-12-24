// Helpers for the Beacon theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Beacon's own accent and the landing page parts (start page, features, pricing, questions, quotes).
// Themes may import only `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPost, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuestions, toQuotes, type Question, type Quote } from './shared/quotes';
import { parsePrice, toFeatures, toPlans, type Feature, type Plan } from './landing';

export * from './shared/kit';
export { parsePrice, toFeatures, toPlans, toQuestions, toQuotes, type Feature, type Plan, type Question, type Quote };

/** Beacon's own accent (a warm orange), used while the site keeps Mayo's out-of-the-box primary colour. */
const ORANGE = '#c2410c';

/**
 * Accent custom properties, checked against Beacon's surface colours (#fbf1ea light, #221811 dark: the
 * hero, the feature and plan cards and the start band). They are the harder case, so the accent also
 * passes on the page backgrounds (#ffffff, #110c09).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, ORANGE, { light: '#fbf1ea', dark: '#221811' });
}

/**
 * Where "Get started" goes: the published `signup` page, else `contact` (a fresh install has one). Null
 * when the site has neither.
 */
export async function getStartPage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await getPost('page', 'signup', viewer)) ?? (await getPost('page', 'contact', viewer));
}

export async function getFeaturesPage(viewer?: Viewer): Promise<{ page: ThemePost; features: Feature[] } | null> {
  const page = await getPost('page', 'features', viewer);
  return page && !page.locked ? { page, features: toFeatures(page.blocks) } : null;
}

export async function getPricingPage(viewer?: Viewer): Promise<{ page: ThemePost; plans: Plan[] } | null> {
  const page = await getPost('page', 'pricing', viewer);
  return page && !page.locked ? { page, plans: toPlans(page.blocks) } : null;
}

/** Common questions from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}

/** Quotes from happy customers, from the same plugin, [] without it. */
export async function getReviews(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
