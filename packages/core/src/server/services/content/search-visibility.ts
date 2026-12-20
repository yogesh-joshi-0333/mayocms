/**
 * @module services/content/search-visibility.ts
 * @description The "Allow search engines to index this site" setting (`blog_public`). When it is off (staging sites,
 * private sites), robots.txt disallows everything and every public page answers with `X-Robots-Tag: noindex, nofollow`.
 */
import { eq } from 'drizzle-orm';
import { join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';

const CACHE_MS = 5_000;
let cached: { allowed: boolean; at: number } | null = null;

/** Forget the remembered value; called when settings are saved. */
export function resetIndexingCache(): void {
  cached = null;
}

/** True unless an admin switched indexing off. A site that cannot be read yet counts as allowed. */
export async function isIndexingAllowed(): Promise<boolean> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.allowed;
  let allowed = true;
  try {
    const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
    const { siteSettings } = schemaFor(db);
    const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'blog_public')));
    allowed = row?.value !== 'false';
  } catch {
    // not installed yet, or the database is not reachable: do not hide a site because of that
  }
  cached = { allowed, at: Date.now() };
  return allowed;
}
