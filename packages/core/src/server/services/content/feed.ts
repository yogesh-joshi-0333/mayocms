/**
 * @module services/content/feed.ts
 * @description Public feeds of the newest public posts, in RSS 2.0 (`/feed.xml`), Atom (`/feed.atom`) and
 * JSON Feed 1.1 (`/feed.json`) — for the whole site, for one category, tag or author
 * (`/category/<slug>/feed.xml`, `/tag/<slug>/feed.atom`, `/author/<username>/feed.json`, …),
 * for one date period (`/2026/feed.xml`, `/2026/12/feed.atom`, `/2026/12/31/feed.json`) and
 * for one search (`/search/feed.xml?q=…`, the same public posts the search page lists).
 * Titles and excerpts only: members-only and password posts are left out entirely, as are drafts.
 * Returns null when the category, tag or author does not exist (the route answers 404); an existing
 * but empty archive is an empty feed, like its archive page. Older posts page with `?page=N`
 * (20 a page): each format links its previous/next page, so a reader can walk the whole
 * archive instead of only ever seeing the newest 20.
 */

import { and, desc, eq, inArray, isNull, lte, ne, or, sql, count, gte, like, lt } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { extractPlainTextFromBlocks, searchPublished } from './search-service.js';
import { getLocaleConfig } from './i18n-service.js';
import { absolutizeHtmlUrls, FEED_PAGE_SIZE, feedPageUrls, dateFeedPeriod, uniqueFeedAuthors, seoDateTime } from '../../../shared/seo.js';
import { blocksToHtml, extractPlainText, type TipTapNode } from './tiptap-html.js';
import { parseBlocks } from './public-content-service.js';
import { mediaPublicUrl } from '../media/storage-provider.js';
import { termTreeIds } from './term-service.js';

import { comments, customPostTypes, mediaAssets } from '../../db/schema.js';
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export type FeedFormat = 'rss' | 'atom' | 'json';

/** Default items in a feed; a reader may ask for fewer/more with `?limit=` up to the cap. */
export const FEED_DEFAULT_LIMIT = 20;
export const FEED_MAX_LIMIT = 100;

/**
 * A `?limit=` value: undefined = the default, null = junk (the route answers 400, never a
 * silently different feed), otherwise 1..FEED_MAX_LIMIT (larger asks are capped, not refused).
 */
export function parseFeedLimit(raw: unknown): number | undefined | null {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^\d{1,6}$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (value < 1) return null;
  return Math.min(value, FEED_MAX_LIMIT);
}

export type FeedScope =
  | { kind: 'site' }
  | { kind: 'term'; taxonomy: 'category' | 'post_tag'; slug: string }
  | { kind: 'author'; username: string }
  | { kind: 'date'; year: string; month?: string; day?: string }
  | { kind: 'search'; query: string }
  | { kind: 'type'; postTypeSlug: string };

interface FeedItem {
  title: string;
  link: string;
  excerpt: string;
  /** The full body as safe HTML with absolute addresses ('' when the post has no body). */
  contentHtml: string;
  /** Absolute featured-image address, when the post has one. */
  image: string | null;
  authorName: string;
  authorUrl: string;
  publishedAt: string;
  updatedAt: string;
  categories: Array<{ slug: string; name: string }>;
  /** Approved comments only; pending/spam/trash are never counted in public. */
  commentCount: number;
  imageMime: string | null;
}

/** A feed summary: the excerpt, or the start of the post text when the author wrote none. */
export function feedSummary(excerpt: string | null, contentBlocks: string, max = 300): string {
  const own = (excerpt ?? '').trim();
  if (own) return own;
  const text = extractPlainTextFromBlocks(contentBlocks);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * A feed date as ISO. A stored timestamp without a zone is UTC (database
 * default shape), read as UTC by `seoDateTime` — `new Date(value)` would read
 * it as server-local time and move the post by the time-zone offset. Junk
 * falls back to the next known date, then the epoch: never "now", which
 * would make an old post look freshly published on every fetch.
 */
const isoDate = (...values: Array<string | null | undefined>): string => {
  for (const value of values) {
    const clean = seoDateTime(value);
    if (clean) return new Date(clean).toISOString();
  }
  return new Date(0).toISOString();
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
  selfPath: string,
  page = 1,
  options: { limit?: number; imageUrl?: string | null; iconUrl?: string | null } = {}
): Promise<string | null> {
  const connection = getDatabase();
  const { db } = connection;
  const { posts, users, terms, postTerms } = schemaFor(db);
  const base = siteUrl.replace(/\/+$/, '');

  let title = siteTitle;
  let homePath = '/';
  let feedAuthor: { name: string; url: string } | null = null;
  let feedAuthorName: string | null = null;
  const conditions = [
    eq(posts.status, 'published'),
    ne(posts.visibility, 'members'),
    ne(posts.visibility, 'password'),
    or(isNull(posts.publishedAt), lte(posts.publishedAt, new Date().toISOString()))!,
  ];
  let termId: string | null = null;
  if (scope.kind === 'type') {
    const type = await execGet(
      db.select({ slug: customPostTypes.slug, pluralName: customPostTypes.pluralName }).from(customPostTypes).where(eq(customPostTypes.slug, scope.postTypeSlug))
    );
    if (!type) return null;
    conditions.push(eq(posts.postTypeSlug, type.slug));
    title = `${type.pluralName} | ${siteTitle}`;
    homePath = type.slug === 'post' ? '/' : `/${encodeURIComponent(type.slug)}`;
  } else {
    conditions.push(eq(posts.postTypeSlug, 'post'));
  }
  // The archive a term feed belongs to, named once at feed level (not only per item).
  let scopeTerm: { name: string; slug: string } | null = null;
  if (scope.kind === 'term') {
    const term = await execGet(
      db.select({ id: terms.id, name: terms.name, slug: terms.slug }).from(terms).where(and(eq(terms.taxonomySlug, scope.taxonomy), eq(terms.slug, scope.slug)))
    );
    if (!term) return null;
    termId = term.id;
    scopeTerm = { name: term.name, slug: term.slug };
    title = `${term.name} | ${siteTitle}`;
    homePath = `/${scope.taxonomy === 'category' ? 'category' : 'tag'}/${encodeURIComponent(term.slug)}`;
  } else if (scope.kind === 'date') {
    const period = dateFeedPeriod(scope.year, scope.month, scope.day);
    if (!period) return null;
    // The period a post belongs to is its publish day, as on the date archive page.
    const publishedDay = sql<string>`coalesce(${posts.publishedAt}, ${posts.createdAt})`;
    conditions.push(gte(publishedDay, period.start), lt(publishedDay, period.end));
    title = `Posts from ${period.label} | ${siteTitle}`;
    homePath = period.path;
  } else if (scope.kind === 'search') {
    title = `Search: ${scope.query} | ${siteTitle}`;
    homePath = `/search?q=${encodeURIComponent(scope.query)}`;
  } else if (scope.kind === 'author') {
    const author = await execGet(
      db
        .select({ id: users.id, username: users.username, displayName: users.displayName, status: users.status })
        .from(users)
        .where(sql`lower(${users.username}) = ${scope.username.toLowerCase()}`)
    );
    // A suspended or pending author's archive is not public, so neither is their feed.
    if (!author || author.status !== 'active') return null;
    conditions.push(eq(posts.authorId, author.id));
    feedAuthorName = author.displayName || author.username;
    title = `${feedAuthorName} | ${siteTitle}`;
    homePath = `/author/${encodeURIComponent(author.username)}`;
    feedAuthor = { name: author.displayName || author.username, url: `${base}${homePath}` };
  }

  const query = db
    .select({
      id: posts.id,
      slug: posts.slug,
      postTypeSlug: posts.postTypeSlug,
      title: posts.title,
      excerpt: posts.excerpt,
      contentBlocks: posts.contentBlocks,
      publishedAt: posts.publishedAt,
      createdAt: posts.createdAt,
      updatedAt: posts.updatedAt,
      authorName: users.displayName,
      authorUsername: users.username,
      imageFile: mediaAssets.fileName,
      imageMime: mediaAssets.mimeType,
    })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id));
  const pageSize = Math.min(options.limit ?? FEED_PAGE_SIZE, FEED_MAX_LIMIT);
  const offset = (Math.max(1, page) - 1) * pageSize;
  let rows;
  if (scope.kind === 'search') {
    // Exactly the posts the search page may show: published, public, blog posts.
    const searchable = [...conditions, eq(posts.visibility, 'public')];
    const hits = await searchPublished(connection, scope.query, 30);
    if (hits.length > 0) {
      const found = await execAll(query.where(and(...searchable, inArray(posts.id, hits.map((h) => h.id)))));
      const byId = new Map(found.map((r) => [r.id, r]));
      rows = hits.map((h) => byId.get(h.id)).filter((r): r is NonNullable<typeof r> => Boolean(r)).slice(offset, offset + pageSize + 1);
    } else {
      const pattern = `%${scope.query}%`;
      rows = await execAll(
        query
          .where(and(...searchable, or(like(posts.title, pattern), like(posts.excerpt, pattern), like(posts.contentBlocks, pattern))))
          .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
          .limit(pageSize + 1)
          .offset(offset)
      );
    }
  } else {
    rows = await execAll(
      (termId
        ? query.where(and(...conditions, inArray(posts.id, db.select({ id: postTerms.postId }).from(postTerms).where(inArray(postTerms.termId, await termTreeIds(db, termId))))))
        : query.where(and(...conditions))
      )
        .orderBy(desc(posts.publishedAt), desc(posts.createdAt))
        .limit(pageSize + 1)
        .offset(offset)
    );
  }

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

  // Approved comment counts for the listed posts, in one query, so feed
  // readers can show the count and find each post's comments feed.
  const commentCountByPost = new Map<string, number>();
  if (rows.length > 0) {
    const countRows = await execAll(
      db
        .select({ postId: comments.postId, n: count() })
        .from(comments)
        .where(and(inArray(comments.postId, rows.map((r) => r.id)), eq(comments.status, 'approved')))
        .groupBy(comments.postId)
    );
    for (const row of countRows) commentCountByPost.set(row.postId, Number(row.n) || 0);
  }

  const hasNextPage = rows.length > pageSize;
  const pageRows = rows.slice(0, pageSize);
  const items: FeedItem[] = pageRows.map((p) => {
    const link = `${base}/${encodeURIComponent(p.postTypeSlug)}/${encodeURIComponent(p.slug)}`;
    const imagePath = p.imageFile ? mediaPublicUrl(p.imageFile) : null;
    const image = imagePath ? (imagePath.startsWith('http') ? imagePath : `${base}${imagePath.startsWith('/') ? '' : '/'}${imagePath}`) : null;
    let contentHtml = '';
    try { contentHtml = absolutizeHtmlUrls(blocksToHtml(parseBlocks(p.contentBlocks) as unknown as TipTapNode[]), base); } catch { contentHtml = ''; }
    return {
      title: p.title,
      link,
      excerpt: feedSummary(p.excerpt, p.contentBlocks),
      contentHtml,
      image,
      imageMime: p.imageMime ?? null,
      authorName: p.authorName,
      authorUrl: `${base}/author/${encodeURIComponent(p.authorUsername)}`,
      publishedAt: isoDate(p.publishedAt, p.createdAt),
      updatedAt: isoDate(p.updatedAt, p.publishedAt, p.createdAt),
      categories: categoriesByPost.get(p.id) ?? [],
      commentCount: commentCountByPost.get(p.id) ?? 0,
    };
  });
  const language = (await getLocaleConfig(db).catch(() => null))?.defaultLocale ?? 'en';
  const updated = items.reduce((max, item) => (item.updatedAt > max ? item.updatedAt : max), items[0]?.updatedAt ?? new Date(0).toISOString());
  const homeUrl = `${base}${homePath}`;
  const pageUrls = feedPageUrls(base, selfPath, page, hasNextPage);
  const selfUrl = pageUrls.self;
  const feedDescription = description || siteTitle;
  const rights = `Copyright ${new Date().getUTCFullYear()} ${siteTitle}`;

  if (format === 'json') {
    return JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title,
      home_page_url: homeUrl,
      feed_url: selfUrl,
      description: feedDescription,
      language,
      ...(options.imageUrl ? { icon: options.imageUrl } : {}),
      ...(options.iconUrl ? { favicon: options.iconUrl } : {}),
      ...(pageUrls.next ? { next_url: pageUrls.next } : {}),
      ...(feedAuthor ? { authors: [feedAuthor] } : {}),
      // The distinct authors of the listed posts (archive addresses, never emails).
      authors: uniqueFeedAuthors(items.map((item) => ({ name: item.authorName, url: item.authorUrl }))),
      items: items.map((item) => ({
        id: item.link,
        url: item.link,
        title: item.title,
        summary: item.excerpt,
        ...(item.image ? { image: item.image } : {}),
        ...(item.contentHtml ? { content_html: item.contentHtml } : {}),
        date_published: item.publishedAt,
        date_modified: item.updatedAt,
        authors: [{ name: item.authorName, url: item.authorUrl }],
        tags: item.categories.map((c) => c.name),
      })),
    });
  }

  if (format === 'atom') {
    const entries = items
      .map(
        (item) =>
          `<entry><title>${escapeXml(item.title)}</title><link rel="alternate" type="text/html" href="${escapeXml(item.link)}"/><id>${escapeXml(item.link)}</id>` +
          `<published>${item.publishedAt}</published><updated>${item.updatedAt}</updated>` +
          `<author><name>${escapeXml(item.authorName)}</name><uri>${escapeXml(item.authorUrl)}</uri></author>` +
          `<link rel="replies" type="application/atom+xml" href="${escapeXml(`${item.link}/comments/feed.atom`)}" thr:count="${item.commentCount}"/>` + (item.image ? `<link rel="enclosure" type="${escapeXml(item.imageMime ?? 'image/jpeg')}" href="${escapeXml(item.image)}"/>` : '') +
          item.categories
            .map((c) => `<category term="${escapeXml(c.slug)}" scheme="${escapeXml(`${base}/category`)}" label="${escapeXml(c.name)}"/>`)
            .join('') +
          `<summary>${escapeXml(item.excerpt)}</summary>${item.contentHtml ? `<content type="html">${escapeXml(item.contentHtml)}</content>` : ''}</entry>`
      )
      .join('');
    const feedCategory = scopeTerm
      ? `<category term="${escapeXml(scopeTerm.slug)}" label="${escapeXml(scopeTerm.name)}" scheme="${escapeXml(`${base}${homePath.replace(/\/[^/]+$/, '/')}`)}"/>`
      : '';
    return (
      `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:thr="http://purl.org/syndication/thread/1.0">` +
      `<title>${escapeXml(title)}</title><subtitle>${escapeXml(feedDescription)}</subtitle><rights>${escapeXml(rights)}</rights>` +
      `<link href="${escapeXml(homeUrl)}"/><link rel="self" href="${escapeXml(selfUrl)}"/>${pageUrls.next ? `<link rel="next" href="${escapeXml(pageUrls.next)}"/>` : ''}${pageUrls.prev ? `<link rel="prev" href="${escapeXml(pageUrls.prev)}"/>` : ''}` +
      `<id>${escapeXml(selfUrl)}</id><updated>${updated}</updated>${feedCategory}${entries}</feed>`
    );
  }

  const rssItems = items
    .map(
      (item) =>
        `<item><title>${escapeXml(item.title)}</title><link>${escapeXml(item.link)}</link>` +
        `<comments>${escapeXml(`${item.link}#comments`)}</comments><dc:creator>${escapeXml(item.authorName)}</dc:creator>` +
        `<guid isPermaLink="true">${escapeXml(item.link)}</guid><pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>` +
        item.categories.map((c) => `<category domain="${escapeXml(`${base}/category/${encodeURIComponent(c.slug)}`)}">${escapeXml(c.name)}</category>`).join('') +
        `<description>${escapeXml(item.excerpt)}</description>${item.contentHtml ? `<content:encoded><![CDATA[${item.contentHtml.replaceAll(']]>', ']]]]><![CDATA[>')}]]></content:encoded>` : ''}${item.image ? `<enclosure url="${escapeXml(item.image)}" type="${escapeXml(item.imageMime ?? 'image/jpeg')}"/>` : ''}<slash:comments>${item.commentCount}</slash:comments><wfw:commentRss>${escapeXml(`${item.link}/comments/feed.xml`)}</wfw:commentRss></item>`
    )
    .join('');
  const lastBuild = items.reduce((max, item) => (item.updatedAt > max ? item.updatedAt : max), items[0]?.updatedAt ?? new Date().toISOString());
  const channelCategory = scopeTerm
    ? `<category domain="${escapeXml(homeUrl)}">${escapeXml(scopeTerm.name)}</category>`
    : '';
  return (
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:sy="http://purl.org/rss/1.0/modules/sy/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:slash="http://purl.org/rss/1.0/modules/slash/" xmlns:wfw="http://wellformedweb.org/CommentAPI/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>` +
    `<title>${escapeXml(title)}</title><link>${escapeXml(homeUrl)}</link><description>${escapeXml(feedDescription)}</description>` +
    `<language>${escapeXml(language)}</language><copyright>${escapeXml(rights)}</copyright><generator>Mayo</generator><ttl>60</ttl><sy:updatePeriod>hourly</sy:updatePeriod><sy:updateFrequency>1</sy:updateFrequency>` +
    `<atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>${pageUrls.next ? `<atom:link href="${escapeXml(pageUrls.next)}" rel="next" type="application/rss+xml"/>` : ''}${pageUrls.prev ? `<atom:link href="${escapeXml(pageUrls.prev)}" rel="prev" type="application/rss+xml"/>` : ''}<lastBuildDate>${new Date(lastBuild).toUTCString()}</lastBuildDate>${channelCategory}${rssItems}<textInput><title>Search ${escapeXml(siteTitle)}</title><description>Search posts</description><name>q</name><link>${escapeXml(`${base}/search`)}</link></textInput></channel></rss>`
  );
}

/** The site's RSS feed (`/feed.xml`), kept for existing callers. */
export async function rssFeed(siteUrl: string, title: string, description: string): Promise<string> {
  return (await feedDocument(siteUrl, title, description, 'rss', { kind: 'site' }, '/feed.xml'))!;
}

export type CommentsFeedScope = { kind: 'site' } | { kind: 'post'; postTypeSlug: string; slug: string };

/**
 * Comments feed (`/comments/feed.xml`, `/post/<slug>/comments/feed.atom`, …): the newest
 * approved comments on public, already-live posts — site-wide or for one post/page.
 * Pending/spam/trash comments and comments on draft, members-only, password or
 * future-dated posts never appear, and a commenter's email is never printed.
 * Null when the named post does not exist as a public page (the route answers 404).
 */
export async function commentsFeedDocument(
  siteUrl: string,
  siteTitle: string,
  format: FeedFormat,
  scope: CommentsFeedScope,
  selfPath: string
): Promise<string | null> {
  const { db } = getDatabase();
  const { comments, posts } = schemaFor(db);
  const base = siteUrl.replace(/\/+$/, '');
  const now = new Date().toISOString();

  let title = `Comments | ${siteTitle}`;
  let homePath = '/';
  const conditions = [
    eq(comments.status, 'approved'),
    eq(posts.status, 'published'),
    ne(posts.visibility, 'members'),
    ne(posts.visibility, 'password'),
  ];
  if (scope.kind === 'post') {
    const post = await execGet(
      db
        .select({ id: posts.id, title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug, publishedAt: posts.publishedAt })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, scope.postTypeSlug), eq(posts.slug, scope.slug), ...conditions.slice(1)))
    );
    if (!post || (post.publishedAt && post.publishedAt > now)) return null;
    conditions.push(eq(comments.postId, post.id));
    title = `Comments on ${post.title} | ${siteTitle}`;
    homePath = post.postTypeSlug === 'page' ? `/${encodeURIComponent(post.slug)}` : `/${post.postTypeSlug}/${encodeURIComponent(post.slug)}`;
  }

  const rows = await execAll(
    db
      .select({
        id: comments.id,
        authorName: comments.authorName,
        content: comments.content,
        createdAt: comments.createdAt,
        postTitle: posts.title,
        postSlug: posts.slug,
        postTypeSlug: posts.postTypeSlug,
        publishedAt: posts.publishedAt,
      })
      .from(comments)
      .innerJoin(posts, eq(comments.postId, posts.id))
      .where(and(...conditions))
      .orderBy(desc(comments.createdAt))
      .limit(50)
  );
  const items = rows
    .filter((r) => !r.publishedAt || r.publishedAt <= now)
    .slice(0, 20)
    .map((r) => {
      const postPath = r.postTypeSlug === 'page' ? `/${encodeURIComponent(r.postSlug)}` : `/${r.postTypeSlug}/${encodeURIComponent(r.postSlug)}`;
      return {
        title: `Comment on ${r.postTitle}`,
        link: `${base}${postPath}#comment-${r.id}`,
        excerpt: r.content,
        authorName: r.authorName,
        publishedAt: isoDate(r.createdAt),
        updatedAt: isoDate(r.createdAt),
      };
    });
  const homeUrl = `${base}${homePath}`;
  const selfUrl = `${base}${selfPath}`;
  const feedDescription = `Recent comments on ${siteTitle}`;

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
      })),
    });
  }
  if (format === 'atom') {
    const updated = items[0]?.updatedAt ?? new Date().toISOString();
    const entries = items
      .map(
        (item) =>
          `<entry><title>${escapeXml(item.title)}</title><link href="${escapeXml(item.link)}"/><id>${escapeXml(item.link)}</id>` +
          `<published>${item.publishedAt}</published><updated>${item.updatedAt}</updated>` +
          `<author><name>${escapeXml(item.authorName)}</name></author>` +
          `<summary>${escapeXml(item.excerpt)}</summary></entry>`
      )
      .join('');
    return (
      `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:thr="http://purl.org/syndication/thread/1.0">` +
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
        `<dc:creator>${escapeXml(item.authorName)}</dc:creator>` +
        `<description>${escapeXml(item.excerpt)}</description></item>`
    )
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>` +
    `<title>${escapeXml(title)}</title><link>${escapeXml(homeUrl)}</link><description>${escapeXml(feedDescription)}</description>` +
    `<language>en</language><generator>Mayo</generator><ttl>60</ttl>` +
    `<atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>${rssItems}</channel></rss>`
  );
}
