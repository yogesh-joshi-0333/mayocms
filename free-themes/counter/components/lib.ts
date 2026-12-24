// Helpers for the Counter shop theme: the shared kit (components/shared/kit.ts, from free-themes/_shared)
// plus Counter's own accent and the shop parts (products, the order page, promises, reviews).
// Themes may import only `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPost, getPosts, getTerms, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuotes, type Quote } from './shared/quotes';
import { isProduct, SHOP_CATEGORIES, SOLD_OUT_TAG, toProduct, toPromises, type Product, type Promise_ } from './shop';

export * from './shared/kit';
export * from './shop';
export type { Quote };

/** Counter's own accent (a deep rose), used while the site keeps Mayo's out-of-the-box primary colour. */
const ROSE = '#be123c';

/**
 * Accent custom properties, checked against Counter's surface colours (#fbf3f4 light, #23161a dark: the
 * hero, the product box and the promises row). They are the harder case, so the accent also passes on
 * the page backgrounds (#ffffff, #120b0d).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, ROSE, { light: '#fbf3f4', dark: '#23161a' });
}

/** The shop category of the site: the first of SHOP_CATEGORIES that exists, or null. */
export async function getShopCategory(): Promise<{ slug: string; name: string; description: string | null } | null> {
  const terms = await getTerms('category');
  for (const slug of SHOP_CATEGORIES) {
    const term = terms.find((t) => t.slug === slug);
    if (term) return { slug: term.slug, name: term.name, description: term.description ?? null };
  }
  return null;
}

/** The newest products (posts in the shop category), at most `limit`. */
export async function getProducts(limit: number, viewer?: Viewer): Promise<ThemePost[]> {
  const shop = await getShopCategory();
  return shop ? getPosts({ term: { taxonomy: 'category', slug: shop.slug }, limit, viewer }) : [];
}

export interface ProductInfo {
  product: Product | null;
  soldOut: boolean;
}

/**
 * The product facts of a post, or null when the post is not in a shop category. A product without a price
 * line still counts (its box then shows no price).
 */
export async function productOf(post: Pick<ThemePost, 'id' | 'blocks' | 'locked'>): Promise<ProductInfo | null> {
  const [categories, tags] = await Promise.all([getTerms('category', { postId: post.id }), getTerms('post_tag', { postId: post.id })]);
  if (!isProduct(categories.map((c) => c.slug))) return null;
  return { product: post.locked ? null : toProduct(post.blocks), soldOut: tags.some((t) => t.slug === SOLD_OUT_TAG) };
}

/** Where a product without its own button sends the visitor: the published `order` page, else `contact`. */
export async function getOrderPage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await getPost('page', 'order', viewer)) ?? (await getPost('page', 'contact', viewer));
}

/** The published `about` page ("Our story"), or null. */
export async function getAboutPage(viewer?: Viewer): Promise<ThemePost | null> {
  return getPost('page', 'about', viewer);
}

/** "Why shop with us": the `promises` page list (see shop.ts), null without the page. */
export async function getPromisesPage(viewer?: Viewer): Promise<{ page: ThemePost; promises: Promise_[] } | null> {
  const page = await getPost('page', 'promises', viewer);
  return page && !page.locked ? { page, promises: toPromises(page.blocks) } : null;
}

/** Quotes from happy customers, from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getReviews(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}
