/**
 * @module services/content/feed.ts
 * @description /feed.xml: an RSS 2.0 feed of the newest public posts. Titles and excerpts only: members-only
 * posts are left out entirely.
 */

import { and, desc, eq, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function rssFeed(siteUrl: string, title: string, description: string): Promise<string> {
  const { db } = getDatabase();
  const { posts } = schemaFor(db);
  const rows = await execAll(
    db
      .select({ slug: posts.slug, title: posts.title, excerpt: posts.excerpt, publishedAt: posts.publishedAt, createdAt: posts.createdAt })
      .from(posts)
      .where(and(eq(posts.status, 'published'), eq(posts.postTypeSlug, 'post'), ne(posts.visibility, 'members'), ne(posts.visibility, 'password')))
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(20)
  );
  const items = rows.map((p) => {
    const link = escapeXml(`${siteUrl}/post/${p.slug}`);
    const date = new Date(p.publishedAt ?? p.createdAt).toUTCString();
    return `<item><title>${escapeXml(p.title)}</title><link>${link}</link><guid>${link}</guid><pubDate>${date}</pubDate><description>${escapeXml(p.excerpt ?? '')}</description></item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${escapeXml(title)}</title><link>${escapeXml(`${siteUrl}/`)}</link><description>${escapeXml(description || title)}</description>${items.join('')}</channel></rss>`;
}
