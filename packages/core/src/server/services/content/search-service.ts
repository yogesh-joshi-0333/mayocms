/**
 * @module services/content/search-service.ts
 * @description SQLite FTS5 Full-Text Search indexer and ranked query service.
 */

import type Database from 'better-sqlite3';
import type { DatabaseConnection } from '../../db/client.js';
import { escapeHtml } from './tiptap-html.js';

export interface FtsSearchHit {
  id: string;
  postTypeSlug: string;
  slug: string;
  title: string;
  excerpt: string | null;
  snippet: string;
  rank: number;
}

/**
 * Published, public posts matching `query` on the active engine: SQLite FTS5, PostgreSQL
 * `tsvector` or MySQL FULLTEXT. Members-only and unpublished posts never match.
 */
export interface PublishedSearchHit {
  id: string;
  title: string;
  slug: string;
  postTypeSlug?: string;
  excerpt?: string | null;
  /** Match snippet with `<mark>` around the matched words, on every engine. */
  snippet?: string;
}

export async function searchPublished(
  connection: DatabaseConnection,
  query: string,
  limit: number
): Promise<PublishedSearchHit[]> {
  if (connection.sqlite) return searchPublishedFts(connection.sqlite, query, limit);
  const hits = connection.mysql
    ? await connection.mysql.searchPostsFulltext(query, limit)
    : await connection.postgres!.searchPostsTsvector(query, limit);
  // PostgreSQL/MySQL have no FTS5 snippet(); build the same <mark> snippet from
  // the excerpt/body text they return, so the API shape does not change by engine.
  return hits.map(({ bodyText, ...hit }) => {
    const snippet = buildSearchSnippet(query, hit.excerpt, bodyText);
    return snippet ? { ...hit, snippet } : hit;
  });
}

/**
 * A `<mark>` snippet around the first matched word, for engines without FTS5's
 * snippet(). The text is marked with private characters first and HTML-escaped
 * by renderSnippet, so post text can never reach a page as markup. MySQL's
 * content_text is a JSON array of the block texts; it is read back as plain text.
 */
export function buildSearchSnippet(query: string, excerpt: string | null | undefined, bodyText: string | null | undefined): string {
  let body = bodyText ?? '';
  if (body.trimStart().startsWith('[')) {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (Array.isArray(parsed)) body = parsed.filter((part): part is string => typeof part === 'string').join(' ');
    } catch {
      // Truncated (the query caps body text) or not JSON after all: drop the
      // array punctuation so the snippet reads as text either way.
      body = body.trimStart().replace(/^\["/, '').replace(/"\]$/, '').replace(/\\"/g, '"').replace(/\\n/g, ' ');
    }
  }
  const text = [excerpt ?? '', body].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const tokens = queryWords(query).flatMap((t) => t.split(' '));
  if (tokens.length === 0) return '';
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_-])((?:${tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[\\p{L}\\p{M}\\p{N}_-]*)`,
    'giu'
  );
  const first = pattern.exec(text);
  const start = first ? Math.max(0, first.index - 60) : 0;
  const window = text.slice(start, start + 180);
  const marked = window.replace(pattern, `${MARK_OPEN}$1${MARK_CLOSE}`);
  return `${start > 0 ? '...' : ''}${renderSnippet(marked)}${start + window.length < text.length ? '...' : ''}`;
}

export function extractPlainTextFromBlocks(contentBlocksJson: string): string {
  try {
    const blocks = JSON.parse(contentBlocksJson) as unknown[];
    const parts: string[] = [];
    // Iterative: stored blocks nested far beyond the validator cap must not overflow.
    const stack: unknown[] = Array.isArray(blocks) ? [...blocks].reverse() : [];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      const rec = node as Record<string, unknown>;
      // A space between blocks, never inside a line: "bold" followed by "," stays "bold,".
      if (rec.type !== 'text') parts.push(' ');
      if (typeof rec.text === 'string') {
        parts.push(rec.text);
      }
      if (Array.isArray(rec.content)) {
        for (let i = rec.content.length - 1; i >= 0; i--) stack.push(rec.content[i]);
      }
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

/** Short text for feeds and lists: the excerpt, or the start of the post text when the author wrote none. */
export function feedSummary(excerpt: string | null, contentBlocks: string, max = 300): string {
  const own = (excerpt ?? '').trim();
  if (own) return own;
  const text = extractPlainTextFromBlocks(contentBlocks);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function ensureFtsIndex(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
      post_id UNINDEXED,
      post_type UNINDEXED,
      slug UNINDEXED,
      title,
      excerpt,
      content_text
    );
  `);

  // Only "is it empty?": counting the whole search table cost every search and save seconds on large sites.
  const indexed = sqlite.prepare('SELECT 1 FROM posts_fts LIMIT 1').get(); // Intentional: raw better-sqlite3 FTS5 query, not Drizzle
  if (!indexed) {
    const rows = sqlite
      .prepare(
        "SELECT id, post_type_slug, slug, title, excerpt, content_blocks FROM posts WHERE status = 'published' AND visibility = 'public'"
      )
      .all() as Array<{ // Intentional: raw better-sqlite3 FTS5 backfill, not Drizzle
      id: string;
      post_type_slug: string;
      slug: string;
      title: string;
      excerpt: string | null;
      content_blocks: string;
    }>;

    const insert = sqlite.prepare(
      'INSERT INTO posts_fts (post_id, post_type, slug, title, excerpt, content_text) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const tx = sqlite.transaction(() => {
      for (const r of rows) {
        insert.run(
          r.id,
          r.post_type_slug,
          r.slug,
          r.title,
          r.excerpt ?? '',
          extractPlainTextFromBlocks(r.content_blocks)
        );
      }
    });
    tx();
  }
}

export function syncPostToFts(
  sqlite: Database.Database,
  post: {
    id: string;
    postTypeSlug: string;
    slug: string;
    title: string;
    excerpt: string | null;
    contentBlocks: string;
    status: string;
    visibility?: string | null;
  }
): void {
  ensureFtsIndex(sqlite);
  sqlite.prepare('DELETE FROM posts_fts WHERE post_id = ?').run(post.id);
  // Only public posts are searchable; a caller that does not say is treated as not public.
  if (post.status === 'published' && post.visibility === 'public') {
    sqlite
      .prepare(
        'INSERT INTO posts_fts (post_id, post_type, slug, title, excerpt, content_text) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        post.id,
        post.postTypeSlug,
        post.slug,
        post.title,
        post.excerpt ?? '',
        extractPlainTextFromBlocks(post.contentBlocks)
      );
  }
}

export function deletePostFromFts(sqlite: Database.Database, postId: string): void {
  ensureFtsIndex(sqlite);
  sqlite.prepare('DELETE FROM posts_fts WHERE post_id = ?').run(postId);
}

/**
 * The words typed in a search. Punctuation inside one becomes a space, because the index splits there too:
 * "node.js" is stored as "node" and "js", so "nodejs" would find nothing.
 */
function queryWords(raw: string): string[] {
  return (
    raw
      .split(/\s+/)
      // Letters, vowel signs (marks) and digits of every script; the marks are needed or Gujarati and Hindi words find nothing.
      .map((t) => t.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, ' ').trim())
      .filter((t) => /[\p{L}\p{N}]/u.test(t))
  );
}

function sanitizeFtsQuery(raw: string): string {
  return queryWords(raw).map((t) => `"${t}"*`).join(' ');
}

/** Posts read at a time for a search the index cannot answer, and at most how many of these steps. */
const TEXT_STEP = 200;
const TEXT_STEPS = 10;

/** True when a visitor can read the searched text in the post. The stored blocks also hold names like "paragraph". */
export function showsText(post: { title: string; excerpt: string | null; contentBlocks: string }, query: string): boolean {
  const wanted = query.trim().toLowerCase();
  return [post.title, post.excerpt ?? '', extractPlainTextFromBlocks(post.contentBlocks)].some((text) => text.toLowerCase().includes(wanted));
}

/**
 * The first `needed` posts whose readable text holds the query. `read` gives the posts whose stored text holds it, newest
 * first; some of those only match a block name, so it goes on reading until there are enough.
 * shortcut: stops after 2000 stored matches, so a word that is also a block name cannot read a whole large site.
 */
export async function findInText<T extends { title: string; excerpt: string | null; contentBlocks: string }>(
  read: (limit: number, offset: number) => Promise<T[]>,
  query: string,
  needed: number
): Promise<T[]> {
  const found: T[] = [];
  for (let step = 0; step < TEXT_STEPS && found.length < needed; step++) {
    const rows = await read(TEXT_STEP, step * TEXT_STEP);
    found.push(...rows.filter((row) => showsText(row, query)));
    if (rows.length < TEXT_STEP) break;
  }
  return found.slice(0, needed);
}

/**
 * The search engine marks matches with these private characters. The snippet is then HTML-escaped and only they become
 * `<mark>`, so text taken from a post can never reach a page as markup (a post that contains the characters itself can
 * at most produce an extra <mark>, which has no attributes).
 */
const MARK_OPEN = '\u0001';
const MARK_CLOSE = '\u0002';

export function renderSnippet(raw: string): string {
  return escapeHtml(raw).replaceAll(MARK_OPEN, '<mark>').replaceAll(MARK_CLOSE, '</mark>');
}

/** Matches ranked before visibility is checked; far more than a page of results. */
const CANDIDATES = 200;

export function searchPublishedFts(
  sqlite: Database.Database,
  rawQuery: string,
  limit: number = 20
): FtsSearchHit[] {
  ensureFtsIndex(sqlite);
  const ftsQuery = sanitizeFtsQuery(rawQuery);
  if (!ftsQuery) return [];

  const size = Math.min(Math.max(limit, 1), 100);
  const columns = `post_id as id, post_type as postTypeSlug, slug, title, excerpt,
         snippet(posts_fts, 5, '${MARK_OPEN}', '${MARK_CLOSE}', '...', 24) as snippet`;
  const visible = `EXISTS (SELECT 1 FROM posts p WHERE p.id = posts_fts.post_id AND p.status = 'published' AND p.visibility = 'public' AND (p.published_at IS NULL OR p.published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`;

  // Rank first, then check and print only the best candidates: on a large site a common word matches
  // tens of thousands of posts, and doing that work for each of them took over a second.
  const best = sqlite
    .prepare(
      `WITH top AS MATERIALIZED (SELECT rowid AS r, bm25(posts_fts) AS score FROM posts_fts WHERE posts_fts MATCH ? ORDER BY score LIMIT ${CANDIDATES})
       SELECT ${columns}, top.score as rank FROM top CROSS JOIN posts_fts ON posts_fts.rowid = top.r
       WHERE posts_fts MATCH ? AND ${visible} ORDER BY top.score LIMIT ?`
    )
    .all(ftsQuery, ftsQuery, size) as FtsSearchHit[];
  if (best.length === size) return best.map(safeHit);

  // Few matches, or the best ones were hidden (an index entry that outlived its post): check them all.
  return sqlite
    .prepare(`SELECT ${columns}, bm25(posts_fts) as rank FROM posts_fts WHERE posts_fts MATCH ? AND ${visible} ORDER BY rank LIMIT ?`)
    .all(ftsQuery, size)
    .map((row) => safeHit(row as FtsSearchHit));
}

const safeHit = (hit: FtsSearchHit): FtsSearchHit => ({ ...hit, snippet: renderSnippet(hit.snippet ?? '') });
