/**
 * @module services/content/feed.ts
 * @description Public feeds of the newest public posts, in RSS 2.0 (`/feed.xml`), Atom (`/feed.atom`) and
 * JSON Feed 1.1 (`/feed.json`) — for the whole site and for one category, tag or author
 * (`/category/<slug>/feed.xml`, `/tag/<slug>/feed.atom`, `/author/<username>/feed.json`, …).
 * Titles and excerpts only: members-only and password posts are left out entirely, as are drafts.
 * Returns null when the category, tag or author does not exist (the route answers 404); an existing
 * but empty archive is an empty feed, like its archive page.
 */

import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export type FeedFormat = 'rss' | 'atom' | 'json';

export type FeedScope =
  | { kind: 'site' }
  | { kind: 'term'; taxonomy: 'category' | 'post_tag'; slug: string }
  | { kind: 'author'; username: string };

interface FeedItem {
  title: string;
  link: string;
  excerpt: string;
  authorName: string;
  publishedAt: string;
  updatedAt: string;
  categories: Array<{ slug: string; name: string }>;
}

const isoDate = (value: string | null | undefined): string => {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
};

/**
 * One feed document. `selfPath` is the address it is served from (`/feed.atom`, …) for the
 * self link feed readers use to follow a feed that moves. Null: no such term or author.
 */
export async function feedDocument(
  siteUrl: string,
  siteTitle: string,
  description: string,
  format: FeedFormat,
  scope: FeedScope,
  selfPath: string
): Promise<string | null> {
  const { db } = getDatabase();
  const { posts, users, terms, postTerms } = schemaFor(db);
  const base = siteUrl.replace(/\/+$/, '');

  let title = siteTitle;
  let homePath = '/';
  const conditions = [
    eq(posts.status, 'published'),
    eq(posts.postTypeSlug, 'post'),
    ne(posts.visibility, 'members'),
    ne(posts.visibility, 'password'),
  ];
  let termId: string | null = null;
  if (scope.kind === 'term') {
    const term = await execGet(
      db.select({ id: terms.id, name: terms.name, slug: terms.slug }).from(terms).where(and(eq(terms.taxonomySlug, scope.taxonomy), eq(terms.slug, scope.slug)))
    );
    if (!term) return null;
    termId = term.id;
    title = `${term.name} | ${siteTitle}`;
    homePath = `/${scope.taxonomy === 'category' ? 'category' : 'tag'}/${encodeURIComponent(term.slug)}`;
  } else if (scope.kind === 'author') {
    const author = await execGet(
      db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users).where(eq(users.username, scope.username))
    );
    if (!author) return null;
    conditions.push(eq(posts.authorId, author.id));
    title = `${author.displayName || author.username} | ${siteTitle}`;
    homePath = `/author/${encodeURIComponent(author.username)}`;
  }

  const query = db
    .select({
      id: posts.id,
      slug: posts.slug,
      title: posts.title,
      excerpt: posts.excerpt,
      publishedAt: posts.publishedAt,
      createdAt: posts.createdAt,
      updatedAt: posts.updatedAt,
      authorName: users.displayName,
    })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id));
  const rows = await execAll(
    (termId
      ? query.innerJoin(postTerms, eq(postTerms.postId, posts.id)).where(and(...conditions, eq(postTerms.termId, termId)))
      : query.where(and(...conditions))
    )
      .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
      .limit(20)
  );

  // The categories of the listed posts, in one query (tags stay out: a feed's categories are its shelves).
  const categoriesByPost = new Map<string, Array<{ slug: string; name: string }>>();
  if (rows.length > 0) {
    const termRows = await execAll(
      db
        .select({ postId: postTerms.postId, slug: terms.slug, name: terms.name })
        .from(postTerms)
        .innerJoin(terms, eq(postTerms.termId, terms.id))
        .where(and(inArray(postTerms.postId, rows.map((r) => r.id)), eq(terms.taxonomySlug, 'category')))
    );
    for (const t of termRows) {
      const list = categoriesByPost.get(t.postId) ?? [];
      list.push({ slug: t.slug, name: t.name });
      categoriesByPost.set(t.postId, list);
    }
  }

  const items: FeedItem[] = rows.map((p) => ({
    title: p.title,
    link: `${base}/post/${encodeURIComponent(p.slug)}`,
    excerpt: p.excerpt ?? '',
    authorName: p.authorName,
    publishedAt: isoDate(p.publishedAt ?? p.createdAt),
    updatedAt: isoDate(p.updatedAt),
    categories: categoriesByPost.get(p.id) ?? [],
  }));
  const homeUrl = `${base}${homePath}`;
  const selfUrl = `${base}${selfPath}`;
  const feedDescription = description || siteTitle;

  if (format === 'json') {
    return JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title,
      home_page_url: homeUrl,
      feed_url: selfUrl,
      description: feedDescription,
      items: items.map((item) => ({
        id: item.link,
        url: item.link,
        title: item.title,
        summary: item.excerpt,
        date_published: item.publishedAt,
        date_modified: item.updatedAt,
        authors: [{ name: item.authorName }],
        tags: item.categories.map((c) => c.name),
      })),
    });
  }

  if (format === 'atom') {
    const updated = items.reduce((max, item) => (item.updatedAt > max ? item.updatedAt : max), items[0]?.updatedAt ?? new Date().toISOString());
    const entries = items
      .map(
        (item) =>
          `<entry><title>${escapeXml(item.title)}</title><link href="${escapeXml(item.link)}"/><id>${escapeXml(item.link)}</id>` +
          `<published>${item.publishedAt}</published><updated>${item.updatedAt}</updated>` +
          `<author><name>${escapeXml(item.authorName)}</name></author>` +
          item.categories.map((c) => `<category term="${escapeXml(c.slug)}" label="${escapeXml(c.name)}"/>`).join('') +
          `<summary>${escapeXml(item.excerpt)}</summary></entry>`
      )
      .join('');
    return (
      `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">` +
      `<title>${escapeXml(title)}</title><subtitle>${escapeXml(feedDescription)}</subtitle>` +
      `<link href="${escapeXml(homeUrl)}"/><link rel="self" href="${escapeXml(selfUrl)}"/>` +
      `<id>${escapeXml(selfUrl)}</id><updated>${updated}</updated>${entries}</feed>`
    );
  }

  const rssItems = items
    .map(
      (item) =>
        `<item><title>${escapeXml(item.title)}</title><link>${escapeXml(item.link)}</link>` +
        `<guid isPermaLink="true">${escapeXml(item.link)}</guid><pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>` +
        item.categories.map((c) => `<category>${escapeXml(c.name)}</category>`).join('') +
        `<description>${escapeXml(item.excerpt)}</description></item>`
    )
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>` +
    `<title>${escapeXml(title)}</title><link>${escapeXml(homeUrl)}</link><description>${escapeXml(feedDescription)}</description>` +
    `<atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>${rssItems}</channel></rss>`
  );
}

/** The site's RSS feed (`/feed.xml`), kept for existing callers. */
export async function rssFeed(siteUrl: string, title: string, description: string): Promise<string> {
  return (await feedDocument(siteUrl, title, description, 'rss', { kind: 'site' }, '/feed.xml'))!;
}
