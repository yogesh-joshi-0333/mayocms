/**
 * @module services/content/comment-author-url.ts
 * @description A commenter's website address (the WordPress `author_url`
 * field), stored as JSON in `site_settings` under `comment_author_url:<id>`
 * like the other per-item working state, so no new table is needed and it
 * works on SQLite/PostgreSQL/MySQL unchanged. Only http/https addresses
 * without embedded credentials are kept.
 */

import { eq, inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execRun } from '../../db/async-adapter.js';

const keyFor = (commentId: string) => `comment_author_url:${commentId}`;

/** Normalises a commenter-supplied address, or null when it is not a plain http/https address. */
export function cleanAuthorUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
  return value.trim();
}

export async function saveCommentAuthorUrl(db: MayoDB, commentId: string, authorUrl: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(
    db.insert(siteSettings).values({ key: keyFor(commentId), value: authorUrl, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: authorUrl } })
  );
}

/** Author URLs for a page of comments, keyed by comment id (missing = none given). */
export async function commentAuthorUrls(db: MayoDB, commentIds: string[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (commentIds.length === 0) return urls;
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(
    db.select().from(siteSettings).where(inArray(siteSettings.key, commentIds.map(keyFor)))
  );
  for (const row of rows) urls.set(row.key.slice('comment_author_url:'.length), row.value);
  return urls;
}

export async function deleteCommentAuthorUrl(db: MayoDB, commentId: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, keyFor(commentId))));
}
