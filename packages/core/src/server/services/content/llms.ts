/**
 * @module services/content/llms.ts
 * @description `/llms.txt` (task 128): a short Markdown map of the public site for AI assistants,
 * in the llmstxt.org shape — site name, one-line summary, then linked sections. Only what a
 * signed-out visitor may read is listed: published, public posts and pages (never members-only,
 * password or draft content), plus the category/tag archives that hold public posts. The route
 * in app.ts serves it only while indexing is on and AI crawlers are allowed; turning either off
 * in Settings makes the address answer 404, the same promise robots.txt makes.
 */

import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';

export const LLMS_MAX_PAGES = 50;
export const LLMS_MAX_POSTS = 50;
export const LLMS_MAX_ARCHIVES = 50;

/** Markdown link text: brackets and line breaks would break the list shape. */
export function llmsText(value: string): string {
  return value.replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function linkList(siteUrl: string, items: Array<{ title: string; path: string; note?: string | null }>): string[] {
  return items.map((item) => {
    const note = item.note ? llmsText(item.note).slice(0, 160) : '';
    return `- [${llmsText(item.title) || item.path}](${siteUrl}${item.path})${note ? `: ${note}` : ''}`;
  });
}

/** The llms.txt document for this site. `siteUrl` has no trailing slash. */
export async function llmsTxt(siteUrl: string, siteTitle: string, siteTagline: string): Promise<string> {
  const { db } = getDatabase();
  const { posts, terms, postTerms } = schemaFor(db);
  const listed = and(eq(posts.status, 'published'), ne(posts.visibility, 'members'), ne(posts.visibility, 'password'));

  const pages = await execAll(
    db
      .select({ slug: posts.slug, title: posts.title, excerpt: posts.excerpt })
      .from(posts)
      .where(and(listed, eq(posts.postTypeSlug, 'page')))
      .orderBy(asc(posts.title), asc(posts.id))
      .limit(LLMS_MAX_PAGES)
  );
  const recent = await execAll(
    db
      .select({ slug: posts.slug, title: posts.title, excerpt: posts.excerpt })
      .from(posts)
      .where(and(listed, eq(posts.postTypeSlug, 'post')))
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt), desc(posts.id))
      .limit(LLMS_MAX_POSTS)
  );
  const archives = await execAll(
    db
      .select({ taxonomy: terms.taxonomySlug, slug: terms.slug, name: terms.name })
      .from(terms)
      .innerJoin(postTerms, eq(postTerms.termId, terms.id))
      .innerJoin(posts, eq(postTerms.postId, posts.id))
      .where(and(listed, inArray(terms.taxonomySlug, ['category', 'post_tag'])))
      .groupBy(terms.id, terms.taxonomySlug, terms.slug, terms.name)
      .orderBy(asc(terms.taxonomySlug), asc(terms.name))
      .limit(LLMS_MAX_ARCHIVES)
  );

  const lines: string[] = [`# ${llmsText(siteTitle) || 'Site'}`, ''];
  if (siteTagline.trim()) lines.push(`> ${llmsText(siteTagline)}`, '');
  lines.push(
    'This file lists the public pages of this site for AI assistants. ' +
      'The full address list is in the sitemap; new posts are in the feed.',
    ''
  );
  if (pages.length > 0) {
    lines.push('## Pages', '', ...linkList(siteUrl, pages.map((p) => ({ title: p.title, path: `/${encodeURIComponent(p.slug)}`, note: p.excerpt }))), '');
  }
  if (recent.length > 0) {
    lines.push('## Recent posts', '', ...linkList(siteUrl, recent.map((p) => ({ title: p.title, path: `/post/${encodeURIComponent(p.slug)}`, note: p.excerpt }))), '');
  }
  if (archives.length > 0) {
    lines.push(
      '## Topics',
      '',
      ...linkList(
        siteUrl,
        archives.map((a) => ({ title: a.name, path: `/${a.taxonomy === 'category' ? 'category' : 'tag'}/${encodeURIComponent(a.slug)}` }))
      ),
      ''
    );
  }
  lines.push(
    '## Optional',
    '',
    `- [Sitemap](${siteUrl}/sitemap.xml): every public address`,
    `- [Feed](${siteUrl}/feed.xml): latest posts as RSS`,
    `- [Home](${siteUrl}/)`,
    ''
  );
  return lines.join('\n');
}
