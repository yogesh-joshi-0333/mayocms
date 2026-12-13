/**
 * @module services/content/search-service.ts
 * @description SQLite FTS5 Full-Text Search indexer and ranked query service.
 */

import type Database from 'better-sqlite3';
import type { DatabaseConnection } from '../../db/client.js';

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
export async function searchPublished(
  connection: DatabaseConnection,
  query: string,
  limit: number
): Promise<Array<{ id: string; title: string; slug: string }>> {
  if (connection.sqlite) return searchPublishedFts(connection.sqlite, query, limit);
  if (connection.mysql) return connection.mysql.searchPostsFulltext(query, limit);
  return connection.postgres!.searchPostsTsvector(query, limit);
}

export function extractPlainTextFromBlocks(contentBlocksJson: string): string {
  try {
    const blocks = JSON.parse(contentBlocksJson) as unknown[];
    const parts: string[] = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const rec = node as Record<string, unknown>;
      if (typeof rec.text === 'string') {
        parts.push(rec.text);
      }
      if (Array.isArray(rec.content)) {
        for (const child of rec.content) walk(child);
      }
    };
    if (Array.isArray(blocks)) {
      for (const b of blocks) walk(b);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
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

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9_-]/g, ''))
    .filter(Boolean);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' ');
}

export function searchPublishedFts(
  sqlite: Database.Database,
  rawQuery: string,
  limit: number = 20
): FtsSearchHit[] {
  ensureFtsIndex(sqlite);
  const ftsQuery = sanitizeFtsQuery(rawQuery);
  if (!ftsQuery) return [];

  const rows = sqlite
    .prepare(
      `SELECT
         post_id as id,
         post_type as postTypeSlug,
         slug,
         title,
         excerpt,
         snippet(posts_fts, 5, '<mark>', '</mark>', '...', 24) as snippet,
         bm25(posts_fts) as rank
       FROM posts_fts
       WHERE posts_fts MATCH ?
         AND post_id IN (SELECT id FROM posts WHERE status = 'published' AND visibility = 'public')
       ORDER BY rank ASC
       LIMIT ?`
    )
    .all(ftsQuery, Math.min(Math.max(limit, 1), 50)) as FtsSearchHit[];

  return rows;
}
