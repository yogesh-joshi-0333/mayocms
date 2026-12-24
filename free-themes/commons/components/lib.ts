// Helpers for the Commons membership theme: the shared kit (components/shared/kit.ts, from
// free-themes/_shared) plus Commons's own accent and the membership parts (join page, perks, plans,
// members-only posts, questions, quotes). Themes may import only `mayocms/theme`, `astro` and relative files.
import { getDefaultSettings, getPluginData, getPost, getPosts, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuestions, toQuotes, type Question, type Quote } from './shared/quotes';
import { joinHref, parsePrice, planSlug, toPerks, toPlans, type Perk, type Plan } from './membership';

export * from './shared/kit';
export { joinHref, parsePrice, planSlug, toPerks, toPlans, toQuestions, toQuotes, type Perk, type Plan, type Question, type Quote };

/** Commons's own accent (an indigo), used while the site keeps Mayo's out-of-the-box primary colour. */
const INDIGO = '#4338ca';

/**
 * Accent custom properties, checked against Commons's surface colours (#eff0fb light, #191a36 dark: the
 * hero, the perk and plan cards, the members lock and the join band). They are the harder case, so the
 * accent also passes on the page backgrounds (#ffffff, #0c0d1d).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, INDIGO, { light: '#eff0fb', dark: '#191a36' });
}

/** Where "Join" goes. `url` is a page address (or /register), `excerpt` the line for the join band. */
export interface JoinTarget {
  url: string;
  excerpt: string | null;
}

/** The address names read as the join page, in order. */
export const JOIN_PAGES = ['join', 'signup'];
/** The address names read as the membership (plans) page, in order. */
export const MEMBERSHIP_PAGES = ['membership', 'plans', 'pricing'];

async function firstPage(slugs: string[], viewer?: Viewer): Promise<ThemePost | null> {
  for (const slug of slugs) {
    const page = await getPost('page', slug, viewer);
    if (page) return page;
  }
  return null;
}

/**
 * Where "Join" goes: the published `join` (or `signup`) page; else Mayo's own sign-up form when
 * Settings → "Anyone can register" is on; else the `contact` page. Null when the site has none of them.
 */
export async function getJoinTarget(viewer?: Viewer): Promise<JoinTarget | null> {
  const page = await firstPage(JOIN_PAGES, viewer);
  if (page) return { url: page.url, excerpt: page.excerpt };
  if ((await getDefaultSettings()).registrationOpen) return { url: '/register', excerpt: null };
  const contact = await getPost('page', 'contact', viewer);
  return contact ? { url: contact.url, excerpt: contact.excerpt } : null;
}

export async function getPerksPage(viewer?: Viewer): Promise<{ page: ThemePost; perks: Perk[] } | null> {
  const page = await getPost('page', 'perks', viewer);
  return page && !page.locked ? { page, perks: toPerks(page.blocks) } : null;
}

export async function getMembershipPage(viewer?: Viewer): Promise<{ page: ThemePost; plans: Plan[] } | null> {
  const page = await firstPage(MEMBERSHIP_PAGES, viewer);
  return page && !page.locked ? { page, plans: toPlans(page.blocks) } : null;
}

/**
 * The newest members-only posts and the newest public ones, out of the newest `scan` posts. Members-only
 * posts come back locked (no body) for a visitor who is not signed in, so only the title, excerpt and
 * picture show.
 */
export async function getMemberAndFreePosts(limit: number, viewer?: Viewer, scan = 24): Promise<{ members: ThemePost[]; free: ThemePost[] }> {
  const posts = await getPosts({ type: 'post', limit: scan, viewer });
  return {
    members: posts.filter((p) => p.visibility === 'members').slice(0, limit),
    free: posts.filter((p) => p.visibility !== 'members').slice(0, limit),
  };
}

/** Common questions from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}

/** Quotes from members, from the same plugin, [] without it. */
export async function getReviews(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
