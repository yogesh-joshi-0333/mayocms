/**
 * @module services/content/sitemap.ts
 * @description sitemap.xml: the home page, every public published post, and the category, tag and author
 * archives that hold at least one (an archive of members-only or draft posts is not offered to crawlers;
 * a suspended or post-less author is not listed either). Reads only addresses and dates, so large sites
 * stay fast, and splits into several files behind an index past the sitemap protocol's limit per file —
 * home and archives count towards that limit. A post's featured image is listed as an image sitemap
 * entry (`<image:image>`), and a translated post carries `xhtml:link` hreflang alternates for every
 * public translation plus `x-default`, so search engines can pair the languages up.
 */

import { and, asc, count, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { buildHreflangLinks, getLocaleConfig, translationPath, type TranslationItem } from './i18n-service.js';

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const IMAGE_NS = 'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"';
const XHTML_NS = 'xmlns:xhtml="http://www.w3.org/1999/xhtml"';
/** The protocol allows 50,000 addresses in one file; one is left spare. */
export const SITEMAP_SIZE = 49_999;

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#38;/g, '&amp;');

/**
 * `page` undefined is /sitemap.xml: all addresses, or an index of /sitemap-N.xml when they do not fit in one
 * file. Returns null for a page that does not exist.
 */
export async function sitemapXml(siteUrl: string, page?: number, size = SITEMAP_SIZE): Promise<string | null> {
  const { db } = getDatabase();
  const { posts, mediaAssets, terms, postTerms, users } = schemaFor(db);
  // Members-only and password posts are not listed (nobody who is not allowed in can open them).
  const listed = and(eq(posts.status, 'published'), ne(posts.visibility, 'members'), ne(posts.visibility, 'password'));
  const [row] = await execAll(db.select({ total: count(), newest: sql<string | null>`max(${posts.updatedAt})` }).from(posts).where(listed));
  const postTotal = Number(row?.total ?? 0);

  // Archives first (home, categories, tags, authors), then posts: one ordered list, sliced per file,
  // so no file ever passes the size limit and no address moves between files while a crawler reads.
  const termRows = await execAll(
    db
      .select({ taxonomy: terms.taxonomySlug, slug: terms.slug, newest: sql<string>`max(${posts.updatedAt})` })
      .from(terms)
      .innerJoin(postTerms, eq(postTerms.termId, terms.id))
      .innerJoin(posts, eq(postTerms.postId, posts.id))
      .where(and(listed, inArray(terms.taxonomySlug, ['category', 'post_tag'])))
      .groupBy(terms.id, terms.taxonomySlug, terms.slug)
      .orderBy(asc(terms.taxonomySlug), asc(terms.slug))
  );
  const authorRows = await execAll(
    db
      .select({ username: users.username, newest: sql<string>`max(${posts.updatedAt})` })
      .from(users)
      .innerJoin(posts, eq(posts.authorId, users.id))
      .where(and(listed, eq(posts.postTypeSlug, 'post'), eq(users.status, 'active')))
      .groupBy(users.id, users.username)
      .orderBy(asc(users.username))
  );
  const archives: Array<{ path: string; lastmod: string | null }> = [
    { path: '/', lastmod: row?.newest ?? null },
    ...termRows.map((t) => ({ path: `/${t.taxonomy === 'category' ? 'category' : 'tag'}/${encodeURIComponent(t.slug)}`, lastmod: t.newest })),
    ...authorRows.map((a) => ({ path: `/author/${encodeURIComponent(a.username)}`, lastmod: a.newest })),
  ];

  const pages = Math.max(1, Math.ceil((archives.length + postTotal) / size));
  const head = '<?xml version="1.0" encoding="UTF-8"?>';

  if (page === undefined && pages > 1) {
    const files = Array.from({ length: pages }, (_, i) => `<sitemap><loc>${escapeXml(siteUrl)}/sitemap-${i + 1}.xml</loc></sitemap>`);
    return `${head}<sitemapindex ${NS}>${files.join('')}</sitemapindex>`;
  }
  const number = page ?? 1;
  if (number < 1 || number > pages) return null;

  const start = (number - 1) * size;
  const archiveSlice = archives.slice(start, start + size);
  const postOffset = Math.max(0, start - archives.length);
  const postLimit = size - archiveSlice.length;
  const items =
    postLimit > 0
      ? await execAll(
          db
            .select({
              type: posts.postTypeSlug,
              slug: posts.slug,
              locale: posts.locale,
              group: posts.translationGroupId,
              updatedAt: posts.updatedAt,
              imageFile: mediaAssets.fileName,
              imageMime: mediaAssets.mimeType,
            })
            .from(posts)
            .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
            .where(listed)
            // The id keeps the files stable: an address must not move between them while a crawler reads them.
            .orderBy(asc(posts.createdAt), asc(posts.id))
            .limit(postLimit)
            .offset(postOffset)
        )
      : [];

  const { defaultLocale, supportedLocales } = await getLocaleConfig(db);
  const many = supportedLocales.length > 1;
  // Every public translation of a listed post: a translation's address can depend on its original's
  // slug, and the hreflang alternates must name them all (members/password translations stay out).
  const groups = new Map<string, TranslationItem[]>();
  if (many) {
    const rows = await execAll(
      db
        .select({ id: posts.id, locale: posts.locale, slug: posts.slug, title: posts.title, postTypeSlug: posts.postTypeSlug, status: posts.status, visibility: posts.visibility, group: posts.translationGroupId })
        .from(posts)
        .where(and(listed, isNotNull(posts.translationGroupId)))
    );
    for (const { group, ...t } of rows) {
      if (!supportedLocales.includes(t.locale)) continue;
      const list = groups.get(group!) ?? [];
      list.push(t);
      groups.set(group!, list);
    }
  }

  const archiveUrls = archiveSlice.map(
    (a) => `<url><loc>${escapeXml(siteUrl + a.path)}</loc>${a.lastmod ? `<lastmod>${escapeXml(a.lastmod)}</lastmod>` : ''}</url>`
  );
  const urls = items.map((p) => {
    const locale = many && supportedLocales.includes(p.locale) ? p.locale : defaultLocale;
    const group = groups.get(p.group ?? '') ?? [];
    const path = translationPath({ id: '', title: '', status: '', visibility: '', slug: p.slug, postTypeSlug: p.type, locale }, group, defaultLocale);
    const alternates = many && group.length > 1 ? buildHreflangLinks(group, siteUrl, defaultLocale) : [];
    const xDefault = alternates.find((a) => a.locale === defaultLocale);
    const hreflang =
      alternates.length > 1
        ? [
            ...alternates.map((a) => `<xhtml:link rel="alternate" hreflang="${escapeXml(a.locale)}" href="${escapeXml(a.href)}"/>`),
            ...(xDefault ? [`<xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(xDefault.href)}"/>`] : []),
          ].join('')
        : '';
    const image =
      p.imageFile && p.imageMime?.startsWith('image/')
        ? `<image:image><image:loc>${escapeXml(`${siteUrl}/uploads/${p.imageFile.split('/').map(encodeURIComponent).join('/')}`)}</image:loc></image:image>`
        : '';
    return `<url><loc>${escapeXml(siteUrl + path)}</loc><lastmod>${escapeXml(p.updatedAt)}</lastmod>${hreflang}${image}</url>`;
  });
  return `${head}<urlset ${NS} ${IMAGE_NS} ${XHTML_NS}>${archiveUrls.join('')}${urls.join('')}</urlset>`;
}
