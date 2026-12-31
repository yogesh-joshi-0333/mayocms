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
type Visibility = { allowed: boolean; aiCrawlers: boolean; blockedCrawlers: string[]; at: number };
// The Express server and the Astro bundle each carry their own copy of this
// module in one process, so the cache lives on globalThis: a settings save
// resetting one copy must not leave the other answering with the old value
// (indexing switched off, pages still saying index) until the TTL expires.
const shared = globalThis as { __mayoVisibilityCache?: Visibility | null };
const getCached = (): Visibility | null => shared.__mayoVisibilityCache ?? null;
const setCached = (value: Visibility | null): void => { shared.__mayoVisibilityCache = value; };

/** Forget the remembered value; called when settings are saved. */
export function resetIndexingCache(): void {
  setCached(null);
}

/** True unless an admin switched indexing off. A site that cannot be read yet counts as allowed. */
async function readVisibility(): Promise<{ allowed: boolean; aiCrawlers: boolean; blockedCrawlers: string[] }> {
  const cached = getCached();
  if (cached && Date.now() - cached.at < CACHE_MS) return cached;
  let allowed = true;
  let aiCrawlers = true;
  let blockedCrawlers: string[] = [];
  try {
    const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
    const { siteSettings } = schemaFor(db);
    const read = async (key: string) =>
      (await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, key))))?.value;
    allowed = (await read('blog_public')) !== 'false';
    aiCrawlers = (await read('ai_crawlers_allowed')) !== 'false';
    const { parseBlockedAiCrawlers } = await import('../../../shared/seo.js');
    blockedCrawlers = parseBlockedAiCrawlers(await read('ai_crawlers_blocked'));
  } catch {
    // not installed yet, or the database is not reachable: do not hide a site because of that
  }
  const fresh = { allowed, aiCrawlers, blockedCrawlers, at: Date.now() };
  setCached(fresh);
  return fresh;
}

export async function isIndexingAllowed(): Promise<boolean> {
  return (await readVisibility()).allowed;
}

/** True unless an admin turned AI crawlers away in Settings (task 128). */
export async function areAiCrawlersAllowed(): Promise<boolean> {
  return (await readVisibility()).aiCrawlers;
}

/** AI crawlers the owner blocked one by one (task 128); empty when none picked. */
export async function blockedAiCrawlers(): Promise<string[]> {
  return (await readVisibility()).blockedCrawlers;
}
