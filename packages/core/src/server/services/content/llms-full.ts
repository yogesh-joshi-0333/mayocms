/**
 * @module services/content/llms-full.ts
 * @description `/llms-full.txt` (task 128): the full text of the site's public
 * pages and posts in one Markdown file, for AI assistants that read a site in
 * one fetch. Only public, published, not-future-dated content is included —
 * members-only, password, draft and scheduled posts never appear. Bounded:
 * at most MAX_ITEMS items, each body capped, and the whole file capped, so a
 * large site cannot turn this address into a memory problem. The route
 * (app.ts) answers 404 while indexing or AI crawlers are switched off.
 */

import { and, desc, eq, isNull, lte, or } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { extractPlainTextFromBlocks } from './search-service.js';
import { getPublicSiteSettings } from './public-content-service.js';

export const LLMS_FULL_MAX_ITEMS = 200;
export const LLMS_FULL_MAX_ITEM_CHARS = 20_000;
export const LLMS_FULL_MAX_TOTAL_CHARS = 2_000_000;

/** One item as Markdown. Pure, so the shape is unit-testable without a database. */
export function llmsFullItem(input: {
  title: string;
  url: string;
  updatedAt: string;
  excerpt: string | null;
  bodyText: string;
}): string {
  const title = input.title.replace(/\s+/g, ' ').trim() || 'Untitled';
  const body = input.bodyText.slice(0, LLMS_FULL_MAX_ITEM_CHARS).trim();
  const lines = [`## ${title}`, '', `Source: ${input.url}`, `Updated: ${input.updatedAt}`, ''];
  if (input.excerpt?.trim()) lines.push(`> ${input.excerpt.replace(/\s+/g, ' ').trim()}`, '');
  if (body) lines.push(body, '');
  return lines.join('\n');
}

export async function llmsFullText(siteUrl: string): Promise<string> {
  const { db } = getDatabase();
  const { posts } = schemaFor(db);
  const now = new Date().toISOString();
  const rows = await execAll(
    db
      .select({
        type: posts.postTypeSlug,
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        updatedAt: posts.updatedAt,
      })
      .from(posts)
      .where(
        and(
          eq(posts.status, 'published'),
          eq(posts.visibility, 'public'),
          or(isNull(posts.publishedAt), lte(posts.publishedAt, now))
        )
      )
      .orderBy(desc(posts.updatedAt), desc(posts.id))
      .limit(LLMS_FULL_MAX_ITEMS)
  );
  const site = await getPublicSiteSettings().catch(() => null);
  const base = siteUrl.replace(/\/+$/, '');
  const head = [
    `# ${site?.siteTitle ?? 'Site'}`,
    '',
    ...(site?.siteTagline ? [`> ${site.siteTagline}`, ''] : []),
    'Full text of the public pages and posts on this site, newest first.',
    `Home: ${base}/`,
    '',
  ].join('\n');
  let out = head;
  for (const row of rows) {
    const path = row.type === 'page' ? `/${row.slug}` : `/${row.type}/${row.slug}`;
    const item = llmsFullItem({
      title: row.title,
      url: `${base}${path.split('/').map(encodeURIComponent).join('/')}`,
      updatedAt: row.updatedAt,
      excerpt: row.excerpt,
      bodyText: extractPlainTextFromBlocks(row.contentBlocks),
    });
    if (out.length + item.length > LLMS_FULL_MAX_TOTAL_CHARS) {
      out += '\n<!-- More content exists on the site; this file is capped. -->\n';
      break;
    }
    out += `${item}\n---\n\n`;
  }
  return out;
}
