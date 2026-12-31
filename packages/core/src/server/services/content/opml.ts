/**
 * @module services/content/opml.ts
 * @description OPML feed directory (`/opml.xml`, task 117): one file a feed reader can
 * import to subscribe to the site feed plus every category, tag and author feed that
 * currently holds a public, already-live post. Archives with only drafts, members-only,
 * password or future-dated posts are left out, as are suspended authors — the directory
 * never names an archive a visitor cannot read.
 */

import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';

const escapeXml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Most feed outlines in one directory; the site feed always comes first. */
export const OPML_MAX_OUTLINES = 500;

export interface OpmlOutline {
  text: string;
  htmlUrl: string;
  xmlUrl: string;
}

/** OPML 2.0 document for the given feeds (pure; titles/addresses escaped, capped). */
export function buildOpml(_siteUrl: string, siteTitle: string, outlines: OpmlOutline[]): string {
  const items = outlines
    .slice(0, OPML_MAX_OUTLINES)
    .map(
      (o) =>
        `<outline text="${escapeXml(o.text)}" title="${escapeXml(o.text)}" type="rss" version="RSS2" htmlUrl="${escapeXml(o.htmlUrl)}" xmlUrl="${escapeXml(o.xmlUrl)}"/>`
    )
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<opml version="2.0"><head><title>${escapeXml(siteTitle)} feeds</title></head>` +
    `<body><outline text="${escapeXml(siteTitle)}" title="${escapeXml(siteTitle)}">${items}</outline></body></opml>`
  );
}

/** The site's feed directory: site feed first, then category, tag and author feeds. */
export async function opmlXml(siteUrl: string, siteTitle: string): Promise<string> {
  const { db } = getDatabase();
  const { posts, terms, postTerms, users } = schemaFor(db);
  const base = siteUrl.replace(/\/+$/, '');
  const now = new Date().toISOString();
  // Public, published and already live. Stored dates may use a space instead of "T";
  // replace() reads the same on SQLite, MySQL and PostgreSQL.
  const live = and(
    eq(posts.status, 'published'),
    eq(posts.postTypeSlug, 'post'),
    ne(posts.visibility, 'members'),
    ne(posts.visibility, 'password'),
    sql`(${posts.publishedAt} IS NULL OR replace(${posts.publishedAt}, ' ', 'T') <= ${now})`
  );

  const termRows = await execAll(
    db
      .select({ taxonomy: terms.taxonomySlug, slug: terms.slug, name: terms.name })
      .from(terms)
      .innerJoin(postTerms, eq(postTerms.termId, terms.id))
      .innerJoin(posts, eq(postTerms.postId, posts.id))
      .where(and(live, inArray(terms.taxonomySlug, ['category', 'post_tag'])))
      .groupBy(terms.id, terms.taxonomySlug, terms.slug, terms.name)
      .orderBy(asc(terms.taxonomySlug), asc(terms.name))
  );
  const authorRows = await execAll(
    db
      .select({ username: users.username, displayName: users.displayName })
      .from(users)
      .innerJoin(posts, eq(posts.authorId, users.id))
      .where(and(live, eq(users.status, 'active')))
      .groupBy(users.id, users.username, users.displayName)
      .orderBy(asc(users.username))
  );

  const outlines: OpmlOutline[] = [
    { text: siteTitle, htmlUrl: `${base}/`, xmlUrl: `${base}/feed.xml` },
    ...termRows.map((t) => {
      const path = `/${t.taxonomy === 'category' ? 'category' : 'tag'}/${encodeURIComponent(t.slug)}`;
      return { text: t.name, htmlUrl: `${base}${path}`, xmlUrl: `${base}${path}/feed.xml` };
    }),
    ...authorRows.map((a) => {
      const path = `/author/${encodeURIComponent(a.username)}`;
      return { text: a.displayName || a.username, htmlUrl: `${base}${path}`, xmlUrl: `${base}${path}/feed.xml` };
    }),
  ];
  return buildOpml(base, siteTitle, outlines);
}
