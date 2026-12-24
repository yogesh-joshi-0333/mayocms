// Helpers for the Hearth real estate theme: the shared kit (components/shared/kit.ts, from
// free-themes/_shared) plus Hearth's own accent and the property parts (listings, the viewing and
// valuation pages, the areas page, clients' quotes and common questions). Themes may import only
// `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPost, getPosts, getTerms, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuestions, toQuotes, type Question, type Quote } from './shared/quotes';
import { LISTING_CATEGORIES, isGone, isListing, toAreas, toListing, type Listing } from './property';

export * from './shared/kit';
export * from './property';
export type { Question, Quote };

/** Hearth's own accent (a deep green-blue), used while the site keeps Mayo's out-of-the-box primary colour. */
const SLATE = '#155e75';

/**
 * Accent custom properties, checked against Hearth's surface colours (#eff6f8 light, #13232a dark: the
 * hero, the listing box and the cards). They are the harder case, so the accent also passes on the page
 * backgrounds (#ffffff, #0a1418).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, SLATE, { light: '#eff6f8', dark: '#13232a' });
}

/** The address names read as the viewing page, in order (`contact` is the last resort). */
export const VIEWING_PAGES = ['viewing', 'book-a-viewing'];
/** The address names read as the valuation page ("Thinking of selling?"), in order. */
export const VALUATION_PAGES = ['valuation', 'sell'];

async function firstPage(slugs: string[], viewer?: Viewer): Promise<ThemePost | null> {
  for (const slug of slugs) {
    const page = await getPost('page', slug, viewer);
    if (page) return page;
  }
  return null;
}

/** The listing category of the site: the first of LISTING_CATEGORIES that exists, or null. */
export async function getListingCategory(): Promise<{ slug: string; name: string; description: string | null } | null> {
  const terms = await getTerms('category');
  for (const slug of LISTING_CATEGORIES) {
    const term = terms.find((t) => t.slug === slug);
    if (term) return { slug: term.slug, name: term.name, description: term.description ?? null };
  }
  return null;
}

/** The newest listings (posts in the listing category), at most `limit`. */
export async function getListings(limit: number, viewer?: Viewer): Promise<ThemePost[]> {
  const cat = await getListingCategory();
  return cat ? getPosts({ term: { taxonomy: 'category', slug: cat.slug }, limit, viewer }) : [];
}

export interface ListingInfo {
  listing: Listing;
  /** Sold or let: the card and the box say so and the viewing button is left out. */
  gone: boolean;
}

/** The listing facts of a post, or null when the post is not in a listing category. A locked post shows none. */
export async function listingOf(post: Pick<ThemePost, 'id' | 'blocks' | 'locked'>): Promise<ListingInfo | null> {
  const [categories, tags] = await Promise.all([getTerms('category', { postId: post.id }), getTerms('post_tag', { postId: post.id })]);
  if (!isListing(categories.map((c) => c.slug))) return null;
  const listing = toListing(post.locked ? [] : post.blocks);
  return { listing, gone: isGone(listing, tags.map((t) => t.slug)) };
}

/** Where a listing without its own button sends the visitor: the `viewing` page, else `contact`. */
export async function getViewingPage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await firstPage(VIEWING_PAGES, viewer)) ?? (await getPost('page', 'contact', viewer));
}

/** "Book a valuation": the `valuation` (or `sell`) page, else `contact`. Null without any. */
export async function getValuationPage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await firstPage(VALUATION_PAGES, viewer)) ?? (await getPost('page', 'contact', viewer));
}

/** "Areas we cover": the `areas` page and its area names, or null. */
export async function getAreasPage(viewer?: Viewer): Promise<{ page: ThemePost; areas: string[] } | null> {
  const page = await getPost('page', 'areas', viewer);
  return page && !page.locked ? { page, areas: toAreas(page.blocks) } : null;
}

/** Quotes from clients, from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getReviews(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}

/** Common questions from the same plugin (its `faq` data), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}
