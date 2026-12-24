// Helpers for the Kindred nonprofit theme: the shared kit (components/shared/kit.ts, from free-themes/_shared)
// plus Kindred's own accent and the nonprofit parts (donate page and amounts, impact figures, programmes, the
// "get involved" page, events, stories and questions). Themes may import only `mayocms/theme`, `astro` and
// relative files.
import { getPluginData, getPluginPart, getPost, sanitizeHref, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuestions, toQuotes, type Question, type Quote } from './shared/quotes';
import { amountValue, firstButton, giveHref, parseFigure, toAmounts, toImpact, toProgrammes, withoutAmounts, type Amount, type Figure, type GiveLink, type Programme } from './cause';

export * from './shared/kit';
export { amountValue, firstButton, giveHref, parseFigure, toAmounts, toImpact, toProgrammes, withoutAmounts, toQuestions, toQuotes, type Amount, type Figure, type GiveLink, type Programme, type Question, type Quote };

/** Kindred's own accent (a deep teal), used while the site keeps Mayo's out-of-the-box primary colour. */
const TEAL = '#0f766e';

/**
 * Accent custom properties, checked against Kindred's surface colours (#ecf6f4 light, #13282a dark: the
 * hero, the impact and programme cards, the amounts and the donate band). They are the harder case, so the
 * accent also passes on the page backgrounds (#ffffff, #0a1718).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, TEAL, { light: '#ecf6f4', dark: '#13282a' });
}

/** The address names read as the donate page, in order. */
export const DONATE_PAGES = ['donate', 'give'];
/** The address names read as the "get involved" page, in order. */
export const INVOLVED_PAGES = ['get-involved', 'volunteer'];
/** The address names read as the programs page, in order. */
export const PROGRAM_PAGES = ['programs', 'programmes', 'our-work'];

async function firstPage(slugs: string[], viewer?: Viewer): Promise<ThemePost | null> {
  for (const slug of slugs) {
    const page = await getPost('page', slug, viewer);
    if (page) return page;
  }
  return null;
}

/** The donate page and what it offers: its gift amounts and where they go. */
export interface Donate {
  /** The donate page (or `contact` when the site has no donate page). */
  page: ThemePost;
  /** Where "Donate" goes: the donate page address. */
  url: string;
  /** Where a gift amount goes: the first button of the donate page (safe address), else the page. */
  give: GiveLink;
  amounts: Amount[];
}

/**
 * Where "Donate" goes: the published `donate` (or `give`) page, with its amounts and its first button as the
 * give link; else the `contact` page (no amounts). Null when the site has none of them.
 */
export async function getDonate(viewer?: Viewer): Promise<Donate | null> {
  const page = await firstPage(DONATE_PAGES, viewer);
  if (page) {
    const open = !page.locked;
    const button = open ? firstButton(page.blocks) : null;
    const href = button ? sanitizeHref(button.href) : '';
    return {
      page,
      url: page.url,
      give: href ? { href, label: button!.label } : { href: page.url, label: 'Donate' },
      amounts: open ? toAmounts(page.blocks) : [],
    };
  }
  const contact = await getPost('page', 'contact', viewer);
  return contact ? { page: contact, url: contact.url, give: { href: contact.url, label: 'Donate' }, amounts: [] } : null;
}

/** "Get involved": the `get-involved` (or `volunteer`) page, else `about`. Null without any. */
export async function getInvolved(viewer?: Viewer): Promise<{ url: string; label: string } | null> {
  const page = await firstPage(INVOLVED_PAGES, viewer);
  if (page) return { url: page.url, label: 'Get involved' };
  const about = await getPost('page', 'about', viewer);
  return about ? { url: about.url, label: 'About us' } : null;
}

export async function getImpactPage(viewer?: Viewer): Promise<{ page: ThemePost; figures: Figure[] } | null> {
  const page = await getPost('page', 'impact', viewer);
  return page && !page.locked ? { page, figures: toImpact(page.blocks) } : null;
}

export async function getProgramsPage(viewer?: Viewer): Promise<{ page: ThemePost; programmes: Programme[] } | null> {
  const page = await firstPage(PROGRAM_PAGES, viewer);
  return page && !page.locked ? { page, programmes: toProgrammes(page.blocks) } : null;
}

/** Coming events as HTML from the free Events Calendar plugin (`mayo-events`), or '' without it. */
export async function getEventsHtml(limit = 3): Promise<string> {
  return getPluginPart('mayo-events', 'upcoming', { limit });
}

/** Common questions from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}

/** Stories from the people the work reaches, volunteers and donors, from the same plugin, [] without it. */
export async function getStories(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
