/**
 * @module services/content/not-found-suggestions.ts
 * @description "Did you mean" links for a missing or removed address (tasks 118/119): public
 * published posts and pages whose slug shares words with the address that was asked for, best
 * match first. Only ever public content — a members-only, password, draft or future-dated post
 * is never suggested, so the list cannot leak that such a page exists.
 */

import { and, desc, eq, isNull, lte, ne, or } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { postPublicPath } from './redirect-service.js';

export interface NotFoundSuggestion {
  title: string;
  path: string;
}

/** Words of an address or slug worth matching on: lower-case, at least three letters, no repeats. */
export function slugWords(value: string): string[] {
  const words = value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  return [...new Set(words)];
}

/**
 * How well a candidate slug matches the asked-for words: shared words count most, a shared
 * word stem (one is the start of the other, both at least four letters) counts half.
 */
export function suggestionScore(asked: string[], slug: string): number {
  const have = slugWords(slug);
  let score = 0;
  for (const word of asked) {
    if (have.includes(word)) score += 2;
    else if (word.length >= 4 && have.some((h) => h.length >= 4 && (h.startsWith(word) || word.startsWith(h)))) score += 1;
  }
  return score;
}

/** Most candidates read for one missing address; the answer is capped far below this. */
const CANDIDATE_MAX = 500;

/**
 * Up to `limit` suggestions for `requestPath`, best first, newest first among equals.
 * An address with no matchable words (or no match) answers an empty list.
 */
export async function notFoundSuggestions(requestPath: string, limit = 5): Promise<NotFoundSuggestion[]> {
  const asked = slugWords(requestPath);
  if (asked.length === 0) return [];
  const { db } = getDatabase();
  const { posts } = schemaFor(db);
  const rows = await execAll(
    db
      .select({ title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug })
      .from(posts)
      .where(
        and(
          eq(posts.status, 'published'),
          ne(posts.visibility, 'members'),
          ne(posts.visibility, 'password'),
          or(isNull(posts.publishedAt), lte(posts.publishedAt, new Date().toISOString()))
        )
      )
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(CANDIDATE_MAX)
  );
  return rows
    .map((r) => ({ title: r.title, path: postPublicPath(r.postTypeSlug, r.slug), score: suggestionScore(asked, r.slug) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(Math.max(limit, 0), 10))
    .map(({ title, path }) => ({ title, path }));
}
