/**
 * @module services/content/default-category.ts
 * @description The default post category (task 61): the category a new post
 * gets when none is chosen, like WordPress's default_category. Chosen under
 * Admin → Settings → Reading (`default_category_id` in site_settings); until
 * one is chosen the seeded Uncategorized category is the default. The
 * default category cannot be deleted or merged away — pick another first.
 */

import { and, eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';

export const DEFAULT_CATEGORY_KEY = 'default_category_id';

/** The default category's term id, or null when the site has no category to fall back to. */
export async function getDefaultCategoryId(db: MayoDB): Promise<string | null> {
  const { siteSettings, terms } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, DEFAULT_CATEGORY_KEY)));
  const chosen = row?.value?.trim();
  if (chosen) {
    const term = await execGet(
      db.select({ id: terms.id }).from(terms).where(and(eq(terms.id, chosen), eq(terms.taxonomySlug, 'category')))
    );
    if (term) return term.id;
    // A stale choice (category removed by hand) falls back to Uncategorized.
  }
  const seeded = await execGet(
    db.select({ id: terms.id }).from(terms).where(and(eq(terms.slug, 'uncategorized'), eq(terms.taxonomySlug, 'category')))
  );
  return seeded?.id ?? null;
}

/** True when this term is the site's default category (and so must not be deleted or merged away). */
export async function isDefaultCategory(db: MayoDB, term: { id: string; taxonomySlug: string }): Promise<boolean> {
  if (term.taxonomySlug !== 'category') return false;
  return (await getDefaultCategoryId(db)) === term.id;
}

/** True when the id names an existing category term (settings validation). */
export async function isCategoryTerm(db: MayoDB, termId: string): Promise<boolean> {
  const { terms } = schemaFor(db);
  const term = await execGet(
    db.select({ id: terms.id }).from(terms).where(and(eq(terms.id, termId), eq(terms.taxonomySlug, 'category')))
  );
  return !!term;
}
