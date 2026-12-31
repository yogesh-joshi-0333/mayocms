/**
 * @module services/content/missing-page-suggestions.ts
 * @description "Did you mean…?" links for a themed 404/410 page (task 119 leftover):
 * public, published, already-live posts and pages whose slug or title shares words
 * with the address that missed. Drafts, members-only, password and future-dated
 * posts are never suggested — a suggestion must not reveal what a visitor may not
 * open. Only addresses and titles are read, newest first, capped, so a flood of
 * missing addresses stays one small query.
 */

import { and, desc, eq, isNull, lte, or } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { getLocaleConfig } from './i18n-service.js';

export interface MissingSuggestion {
  title: string;
  /** Same-site path of the suggested page. */
  path: string;
  postTypeSlug: string;
}

interface Candidate {
  title: string;
  slug: string;
  postTypeSlug: string;
  locale: string;
}

/** Words that say nothing about which page was meant. */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'post', 'page', 'category',
  'tag', 'author', 'archive', 'index', 'html', 'php', 'old', 'new',
]);

/**
 * Meaningful words of a missing address: the last two segments, decoded, split on
 * anything that is not a letter/mark/digit (Gujarati vowel signs stay with their
 * word), short and stop words dropped, at most eight, in address order.
 */
export function missingPathWords(path: string): string[] {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    /* keep the raw path; its words simply match less */
  }
  const segments = decoded.split(/[/?#]/).filter(Boolean).slice(-2);
  const words: string[] = [];
  for (const word of segments.join(' ').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u)) {
    if (word.length < 3 || STOP.has(word) || words.includes(word)) continue;
    words.push(word);
    if (words.length >= 8) break;
  }
  return words;
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
}

/**
 * Rank candidates against the missing address: an exact slug word counts most,
 * then an exact title word, then a shared prefix (a renamed slug often keeps its
 * start). No shared word, no suggestion. At most five, best first; ties keep the
 * caller's order (newest first from the query).
 */
export function rankMissingSuggestions(path: string, candidates: Candidate[], defaultLocale: string): MissingSuggestion[] {
  const wanted = missingPathWords(path);
  if (wanted.length === 0) return [];
  const scored: Array<{ candidate: Candidate; score: number; index: number }> = [];
  candidates.forEach((candidate, index) => {
    const slugWords = wordsOf(candidate.slug);
    const titleWords = wordsOf(candidate.title);
    let score = 0;
    for (const word of wanted) {
      if (slugWords.includes(word)) score += 3;
      else if (titleWords.includes(word)) score += 2;
      else if (word.length >= 4 && slugWords.some((s) => s.startsWith(word) || word.startsWith(s))) score += 1;
    }
    if (score > 0) scored.push({ candidate, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, 5).map(({ candidate }) => {
    const prefix = candidate.locale && candidate.locale !== defaultLocale ? `/${candidate.locale}` : '';
    const path = candidate.postTypeSlug === 'page'
      ? `${prefix}/${encodeURIComponent(candidate.slug)}`
      : `${prefix}/${encodeURIComponent(candidate.postTypeSlug)}/${encodeURIComponent(candidate.slug)}`;
    return { title: candidate.title, path, postTypeSlug: candidate.postTypeSlug };
  });
}

/**
 * Suggestions for a missing address, in the visitor's language when the site has
 * one (other languages only fill gaps the ranking leaves — the query prefers the
 * requested locale, then newest). Empty when nothing similar is public.
 */
export async function missingPageSuggestions(path: string, locale?: string): Promise<MissingSuggestion[]> {
  if (missingPathWords(path).length === 0) return [];
  const { db } = getDatabase();
  const { posts } = schemaFor(db);
  const { defaultLocale, supportedLocales } = await getLocaleConfig(db);
  const now = new Date().toISOString();
  const rows = await execAll(
    db
      .select({ title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug, locale: posts.locale })
      .from(posts)
      .where(
        and(
          eq(posts.status, 'published'),
          eq(posts.visibility, 'public'),
          or(isNull(posts.publishedAt), lte(posts.publishedAt, now))
        )
      )
      .orderBy(desc(posts.updatedAt))
      .limit(500)
  );
  const wanted = locale && supportedLocales.includes(locale) ? locale : defaultLocale;
  const ordered = [...rows.filter((r) => r.locale === wanted), ...rows.filter((r) => r.locale !== wanted)];
  return rankMissingSuggestions(path, ordered, defaultLocale);
}
