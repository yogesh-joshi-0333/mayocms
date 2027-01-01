/**
 * @module services/cache/public-cache-settings.ts
 * @description The owner's public-cache lifetime (`public_cache_s_maxage`,
 * task 121): how many seconds a CDN/shared cache may keep a public page
 * (`Cache-Control: public, s-maxage=N`). Default 600 (the old fixed value);
 * 0 tells shared caches not to keep pages at all. Read with a short memory,
 * like search-visibility, so a page hit costs no database query.
 */

import { eq } from 'drizzle-orm';
import { join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';

export const DEFAULT_PUBLIC_CACHE_S_MAXAGE = 600;
export const MAX_PUBLIC_CACHE_S_MAXAGE = 86_400;

/** Stored value -> seconds: junk or missing is the default, out of range is clamped. */
export function parsePublicCacheSMaxAge(raw: unknown): number {
  if (raw === null || raw === undefined || String(raw).trim() === '') return DEFAULT_PUBLIC_CACHE_S_MAXAGE;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_PUBLIC_CACHE_S_MAXAGE;
  return Math.min(MAX_PUBLIC_CACHE_S_MAXAGE, Math.max(0, Math.floor(n)));
}

const CACHE_MS = 5_000;
let cached: { seconds: number; at: number } | null = null;

export function resetPublicCacheSettingsCache(): void {
  cached = null;
}

export async function publicCacheSMaxAge(): Promise<number> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.seconds;
  let seconds = DEFAULT_PUBLIC_CACHE_S_MAXAGE;
  try {
    const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
    const { siteSettings } = schemaFor(db);
    const row = await execGet(
      db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'public_cache_s_maxage'))
    );
    seconds = parsePublicCacheSMaxAge(row?.value);
  } catch {
    // Not installed yet: the default is the old behaviour.
  }
  cached = { seconds, at: Date.now() };
  return seconds;
}

/** A locale code as Mayo stores it (`gu`, `en-GB`); same shape route-cache strips. */
const LOCALE_SEGMENT = /^[a-z]{2}(?:-[a-zA-Z]{2,4})?$/;

/**
 * Tags for a public page address, so an edit can purge just its pages (task 122).
 * A locale copy (`/gu/post/hello`) also carries the canonical tags
 * (`type:post`, `post:hello`), or a purge by those tags would leave every
 * translated copy in a shared cache; its own `path:` tag stays exact.
 */
export function cacheTagsForPath(path: string): string[] {
  const clean = path.split(/[?#]/)[0]!.replace(/\/+$/, '') || '/';
  const tags = ['page', `path:${clean}`];
  let seg = clean.split('/').filter(Boolean);
  if (seg.length >= 1 && LOCALE_SEGMENT.test(seg[0]!)) seg = seg.slice(1);
  if (seg.length >= 2) tags.push(`type:${seg[0]}`, `${seg[0]}:${seg[1]}`);
  else if (seg.length === 1) tags.push(`page-slug:${seg[0]}`);
  else tags.push('home');
  return tags;
}
