/**
 * @module services/content/sitemap.ts
 * @description sitemap.xml: the home page, every public published post, the category, tag and author
 * archives that hold at least one (an archive of members-only or draft posts is not offered to crawlers;
 * a suspended or post-less author is not listed either), plus addresses plugins add through the
 * `sitemap_urls` filter (permission `hooks:sitemap_urls`). Reads only addresses and dates, so large
 * sites stay fast, and splits into several files behind an index past the sitemap protocol's limit
 * per file — home, archives and plugin addresses count towards that limit. A post's featured image
 * is listed as an image sitemap entry (`<image:image>`, with its alt text as the caption), and a translated post carries `xhtml:link`
 * hreflang alternates for every public translation plus `x-default`, so search engines can pair the
 * languages up.
 */

import { and, asc, count, eq, inArray, isNotNull, ne, notInArray, sql, isNull, notLike, or, desc, gte, lte } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { cleanMetaText, safeSitePath } from '../../../shared/seo.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { buildHreflangLinks, getLocaleConfig, translationPath, type TranslationItem } from './i18n-service.js';
import { isReservedPath } from './redirect-service.js';

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const IMAGE_NS = 'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"';
const XHTML_NS = 'xmlns:xhtml="http://www.w3.org/1999/xhtml"';
/** The protocol allows 50,000 addresses in one file; one is left spare. */
export const SITEMAP_SIZE = 49_999;
/** Most addresses plugins may add together; the rest are left out, never an error. */
export const SITEMAP_PLUGIN_MAX = 10_000;

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#38;/g, '&amp;');

/**
 * A stored date as a sitemap `lastmod` (W3C datetime). SQLite's `CURRENT_TIMESTAMP`
 * shape (`2026-01-02 03:04:05`, UTC) is not a valid lastmod as written, so every
 * value is normalised to ISO; junk is dropped rather than printed.
 */
export function sitemapLastmod(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  const time = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** One address a plugin adds to the sitemap: a same-site path, optional date and picture. */
export interface SitemapPluginUrl {
  path: string;
  lastmod: string | null;
  image: string | null;
}

/**
 * Checks what the `sitemap_urls` filter returned: same-site paths only (never Mayo's own
 * /admin, /api, …), de-duplicated, capped. Junk entries are dropped, not an error.
 */
export function parseSitemapPluginUrls(value: unknown): SitemapPluginUrl[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>(['/']);
  const out: SitemapPluginUrl[] = [];
  for (const entry of value) {
    if (out.length >= SITEMAP_PLUGIN_MAX) break;
    const e = (entry ?? {}) as { path?: unknown; lastmod?: unknown; image?: unknown };
    const path = safeSitePath(e.path);
    if (!path || seen.has(path) || isReservedPath(path)) continue;
    seen.add(path);
    const time = typeof e.lastmod === 'string' ? Date.parse(e.lastmod) : NaN;
    const image =
      typeof e.image === 'string' && /^\/uploads\/[A-Za-z0-9_\-./]{1,300}$/.test(e.image) && !e.image.includes('..')
        ? e.image
        : typeof e.image === 'string' && /^https:\/\/[^\s<>"']{1,500}$/.test(e.image)
          ? e.image
          : null;
    out.push({ path, lastmod: Number.isFinite(time) ? new Date(time).toISOString() : null, image });
  }
  return out;
}

/** Parses the sitemap_excluded_post_types setting: comma-separated slugs, junk dropped, de-duplicated. */
export function parseSitemapExcludedPostTypes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const slug = part.trim().toLowerCase();
    if (/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug) && !out.includes(slug)) out.push(slug);
    if (out.length >= 50) break;
  }
  return out;
}

/** One `<image:image>` entry for a featured image, with its alt text as the image title when it has one. */
export function sitemapImageXml(siteUrl: string, fileName: string, altText: string | null | undefined): string {
  const loc = `${siteUrl}/uploads/${fileName.split('/').map(encodeURIComponent).join('/')}`;
  const title = altText?.trim() ? `<image:title>${escapeXml(altText.trim().slice(0, 300))}</image:title>` : '';
  return `<image:image><image:loc>${escapeXml(loc)}</image:loc>${title}</image:image>`;
}

async function pluginUrls(): Promise<SitemapPluginUrl[]> {
  try {
    return parseSitemapPluginUrls(await pluginEngine.filters.apply('sitemap_urls', [] as unknown[]));
  } catch {
    return [];
  }
}

/**
 * `page` undefined is /sitemap.xml: all addresses, or an index of /sitemap-N.xml when they do not fit in one
 * file. Returns null for a page that does not exist. Plugin addresses stand after the archives and posts and
 * count towards the pages, so every address is in exactly one file.
 */
export async function sitemapXml(siteUrl: string, page?: number, size = SITEMAP_SIZE): Promise<string | null> {
  const { db } = getDatabase();
  const { posts, mediaAssets, terms, postTerms, users, customPostTypes, siteSettings } = schemaFor(db);
  const excludedRow = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'sitemap_excluded_post_types'))).catch(() => null);
  const excludedTypes = parseSitemapExcludedPostTypes(excludedRow?.value);
  // Members-only and password posts are not listed (nobody who is not allowed in can open them).
  // Future-dated published posts are not listed until their time, in the sitemap or the feeds.
  const listed = and(
    eq(posts.status, 'published'),
    ne(posts.visibility, 'members'),
    ne(posts.visibility, 'password'),
    or(isNull(posts.seoRobots), notLike(posts.seoRobots, '%noindex%')),
    ...(excludedTypes.length ? [notInArray(posts.postTypeSlug, excludedTypes)] : []),
    or(isNull(posts.publishedAt), lte(posts.publishedAt, new Date().toISOString()))
  );
  const [row] = await execAll(db.select({ total: count(), newest: sql<string | null>`max(${posts.updatedAt})` }).from(posts).where(listed));
  const postTotal = Number(row?.total ?? 0);

  let extra = await pluginUrls();
  // Archives first (home, categories, tags, authors), then posts, then plugin addresses: one
  // ordered list, sliced per file, so no file ever passes the size limit and no address moves between files while a crawler reads.
  const usedTerms = await execAll(
    db
      .select({ id: terms.id, newest: sql<string>`max(${posts.updatedAt})` })
      .from(terms)
      .innerJoin(postTerms, eq(postTerms.termId, terms.id))
      .innerJoin(posts, eq(postTerms.postId, posts.id))
      .where(and(listed, inArray(terms.taxonomySlug, ['category', 'post_tag'])))
      .groupBy(terms.id)
  );
  const allTerms = await execAll(
    db
      .select({ id: terms.id, parentId: terms.parentId, taxonomy: terms.taxonomySlug, slug: terms.slug, robots: terms.seoRobots })
      .from(terms)
      .where(inArray(terms.taxonomySlug, ['category', 'post_tag']))
      .orderBy(asc(terms.taxonomySlug), asc(terms.slug))
  );
  // A parent category page shows the posts of its sub-categories, so it is listed even without posts of its own.
  const termById = new Map(allTerms.map((t) => [t.id, t]));
  const termNewest = new Map<string, string>();
  for (const used of usedTerms) {
    const seen = new Set<string>();
    for (let id: string | null | undefined = used.id; id && !seen.has(id); id = termById.get(id)?.parentId) {
      seen.add(id);
      if (used.newest > (termNewest.get(id) ?? '')) termNewest.set(id, used.newest);
    }
  }
  const termRows = allTerms
    .filter((t) => termNewest.has(t.id) && !t.robots?.startsWith('noindex'))
    .map((t) => ({ taxonomy: t.taxonomy, slug: t.slug, newest: termNewest.get(t.id)! }));
  const authorRows = await execAll(
    db
      .select({ username: users.username, newest: sql<string>`max(${posts.updatedAt})` })
      .from(users)
      .innerJoin(posts, eq(posts.authorId, users.id))
      .where(and(listed, eq(posts.postTypeSlug, 'post'), eq(users.status, 'active')))
      .groupBy(users.id, users.username)
      .orderBy(asc(users.username))
  );
  // Per-type flag wiring: a type whose owner switched its public list page on
  // (custom_post_types.has_archive) gets that archive address listed, once it holds a
  // listed post. Types without an archive (pages) list their posts only, as before.
  const typeRows = await execAll(
    db
      .select({ slug: customPostTypes.slug, newest: sql<string>`max(${posts.updatedAt})` })
      .from(customPostTypes)
      .innerJoin(posts, eq(posts.postTypeSlug, customPostTypes.slug))
      .where(and(listed, eq(customPostTypes.hasArchive, true)))
      .groupBy(customPostTypes.id, customPostTypes.slug)
      .orderBy(asc(customPostTypes.slug))
  );
  const archives: Array<{ path: string; lastmod: string | null }> = [
    { path: '/', lastmod: row?.newest ?? null },
    ...typeRows.filter((t) => !isReservedPath(`/${t.slug}`)).map((t) => ({ path: `/${encodeURIComponent(t.slug)}`, lastmod: t.newest })),
    ...termRows.map((t) => ({ path: `/${t.taxonomy === 'category' ? 'category' : 'tag'}/${encodeURIComponent(t.slug)}`, lastmod: t.newest })),
    ...authorRows.map((a) => ({ path: `/author/${encodeURIComponent(a.username)}`, lastmod: a.newest })),
  ];

  // A plugin address that repeats home or an archive is listed once, as the archive.
  const archivePaths = new Set(archives.map((a) => a.path));
  extra = extra.filter((e) => !archivePaths.has(e.path));

  const pages = Math.max(1, Math.ceil((archives.length + postTotal + extra.length) / size));
  // The stylesheet only helps a person opening the file; crawlers ignore it.
  const head = '<?xml version="1.0" encoding="UTF-8"?><?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>';

  if (page === undefined && pages > 1) {
    // Per-file lastmod (task 117): the newest change inside each file, so a
    // crawler can skip files that have not changed since its last visit.
    const files: string[] = [];
    for (let i = 0; i < pages; i++) {
      const start = i * size;
      const end = start + size;
      const dates: string[] = [];
      // Normalised ISO for every entry, so the sort below compares like with like
      // (a raw `YYYY-MM-DD HH:MM:SS` stamp would sort and print as invalid lastmod).
      for (const a of archives.slice(start, end)) {
        const at = sitemapLastmod(a.lastmod);
        if (at) dates.push(at);
      }
      const postOffset = Math.max(0, start - archives.length);
      const postLimit = Math.max(0, Math.min(size - archives.slice(start, end).length, postTotal - postOffset));
      if (postLimit > 0) {
        // MariaDB/MySQL reject LIMIT inside an IN subquery ("This version of MariaDB
        // doesn't yet support 'LIMIT & IN/ALL/ANY/SOME subquery'"), so read this
        // file's dates (one short column, at most `size` rows) and take the newest
        // here instead of max(updated_at) over an IN (SELECT ... LIMIT ...) slice.
        const slice = await execAll(
          db
            .select({ updatedAt: posts.updatedAt })
            .from(posts)
            .where(listed)
            .orderBy(asc(posts.createdAt), asc(posts.id))
            .limit(postLimit)
            .offset(postOffset)
        );
        let newest: string | null = null;
        for (const row of slice) {
          const at = sitemapLastmod(row.updatedAt);
          if (at && (!newest || at > newest)) newest = at;
        }
        if (newest) dates.push(newest);
      }
      const extraOffset = archives.length + postTotal;
      for (const e of extra.slice(Math.max(0, start - extraOffset), Math.max(0, end - extraOffset))) {
        if (e.lastmod) dates.push(e.lastmod);
      }
      const lastmod = dates.sort().at(-1);
      files.push(
        `<sitemap><loc>${escapeXml(siteUrl)}/sitemap-${i + 1}.xml</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}</sitemap>`
      );
    }
    return `${head}<sitemapindex ${NS}>${files.join('')}</sitemapindex>`;
  }
  const number = page ?? 1;
  if (number < 1 || number > pages) return null;
  const start = (number - 1) * size;
  const end = start + size;

  const archiveSlice = archives.slice(start, end);
  const postOffset = Math.max(0, start - archives.length);
  const postLimit = Math.max(0, Math.min(size - archiveSlice.length, postTotal - postOffset));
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
              imageAlt: mediaAssets.altText,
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

  // One entry per address: a page whose slug equals a post-type archive (or a plugin
  // address repeating a post) must not list the same <loc> twice.
  const seenLocs = new Set<string>();
  const archiveUrls: string[] = [];
  for (const a of archiveSlice) {
    if (seenLocs.has(a.path)) continue;
    seenLocs.add(a.path);
    const lastmod = sitemapLastmod(a.lastmod);
    archiveUrls.push(`<url><loc>${escapeXml(siteUrl + a.path)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`);
  }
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
    const caption = cleanMetaText(p.imageAlt);
    const image =
      p.imageFile && p.imageMime?.startsWith('image/')
        ? `<image:image><image:loc>${escapeXml(`${siteUrl}/uploads/${p.imageFile.split('/').map(encodeURIComponent).join('/')}`)}</image:loc>${caption ? `<image:caption>${escapeXml(caption)}</image:caption>` : ''}</image:image>`
        : '';
    if (seenLocs.has(path) || archivePaths.has(path)) return '';
    seenLocs.add(path);
    const lastmod = sitemapLastmod(p.updatedAt);
    return `<url><loc>${escapeXml(siteUrl + path)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}${hreflang}${image}</url>`;
  });
  const extraOffset = archives.length + postTotal;
  const extraHere = extra.slice(Math.max(0, start - extraOffset), Math.max(0, end - extraOffset));
  for (const e of extraHere) {
    if (seenLocs.has(e.path)) continue;
    seenLocs.add(e.path);
    const image = e.image
      ? `<image:image><image:loc>${escapeXml(e.image.startsWith('/') ? siteUrl + e.image : e.image)}</image:loc></image:image>`
      : '';
    const lastmod = sitemapLastmod(e.lastmod);
    urls.push(`<url><loc>${escapeXml(siteUrl + e.path)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}${image}</url>`);
  }
  return `${head}<urlset ${NS} ${IMAGE_NS} ${XHTML_NS}>${archiveUrls.join('')}${urls.join('')}</urlset>`;
}

/** How far back the news sitemap reaches; older articles leave it (the main sitemap keeps them). */
export const NEWS_SITEMAP_HOURS = 48;
/** Most articles in one news sitemap file. */
export const NEWS_SITEMAP_MAX = 1_000;

/**
 * `/sitemap-news.xml`: posts published in the last two days, in the news sitemap format
 * (publication name and language, publication date, headline). Public posts only, newest
 * first; an empty file is still a valid answer for a quiet site.
 */
export async function newsSitemapXml(siteUrl: string, siteTitle: string, now: Date = new Date()): Promise<string> {
  const { db } = getDatabase();
  const { posts, siteSettings } = schemaFor(db);
  const since = new Date(now.getTime() - NEWS_SITEMAP_HOURS * 3_600_000).toISOString();
  // Same listing rules as the main sitemap (tasks 116/117): a noindex post,
  // or a post type the owner left out of the sitemap, stays out here too.
  const excludedRow = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'sitemap_excluded_post_types'))).catch(() => null);
  const postTypeExcluded = parseSitemapExcludedPostTypes(excludedRow?.value).includes('post');
  const rows = postTypeExcluded ? [] : await execAll(
    db
      .select({ slug: posts.slug, title: posts.title, publishedAt: posts.publishedAt, locale: posts.locale })
      .from(posts)
      .where(
        and(
          eq(posts.status, 'published'),
          eq(posts.postTypeSlug, 'post'),
          ne(posts.visibility, 'members'),
          ne(posts.visibility, 'password'),
          or(isNull(posts.seoRobots), notLike(posts.seoRobots, '%noindex%')),
          isNotNull(posts.publishedAt),
          gte(posts.publishedAt, since),
          lte(posts.publishedAt, now.toISOString())
        )
      )
      .orderBy(desc(posts.publishedAt))
      .limit(NEWS_SITEMAP_MAX)
  );
  const { defaultLocale } = await getLocaleConfig(db);
  const urls = rows
    .map(
      (r) =>
        `<url><loc>${escapeXml(`${siteUrl}/post/${encodeURIComponent(r.slug)}`)}</loc>` +
        `<news:news><news:publication><news:name>${escapeXml(siteTitle)}</news:name>` +
        `<news:language>${escapeXml(r.locale || defaultLocale)}</news:language></news:publication>` +
        `<news:publication_date>${escapeXml(r.publishedAt!)}</news:publication_date>` +
        `<news:title>${escapeXml(r.title)}</news:title></news:news></url>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset ${NS} xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${urls}</urlset>`;
}

const unescapeXml = (text: string): string =>
  text
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");

/**
 * The plain-text sitemap form of one sitemap document: one page address per
 * line (the text format crawlers also accept). Image addresses
 * (`<image:loc>`) are not page addresses and stay out; anything that is not
 * an http(s) address is dropped rather than printed.
 */
export function textSitemapFromXml(xml: string): string {
  const urls: string[] = [];
  for (const match of xml.matchAll(/<loc>([^<]*)<\/loc>/g)) {
    const url = unescapeXml(match[1] ?? '').trim();
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') urls.push(parsed.href);
    } catch {
      // Not an address: never print it.
    }
  }
  return urls.length > 0 ? `${urls.join('\n')}\n` : '';
}

/**
 * `/sitemap.txt` (and `/sitemap-N.txt` past one file): the same addresses as
 * the XML sitemap, one per line, in the same paging. The bare address is
 * always the first file — a text sitemap has no index form, so a large
 * site's later files are named by their page number like the XML ones.
 * Null for a page that does not exist.
 */
export async function sitemapTxt(siteUrl: string, page?: number, size = SITEMAP_SIZE): Promise<string | null> {
  const xml = await sitemapXml(siteUrl, page ?? 1, size);
  return xml === null ? null : textSitemapFromXml(xml);
}
