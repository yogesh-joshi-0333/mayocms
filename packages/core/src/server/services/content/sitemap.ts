/**
 * @module services/content/sitemap.ts
 * @description sitemap.xml: every public published post. Reads only addresses and dates, so large sites stay
 * fast, and splits into several files behind an index past the sitemap protocol's limit per file. A post's
 * featured image is listed as an image sitemap entry (`<image:image>`) so search engines can find it.
 */

import { and, asc, count, eq, isNotNull, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { getLocaleConfig, translationPath, type TranslationItem } from './i18n-service.js';

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const IMAGE_NS = 'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"';
/** The protocol allows 50,000 addresses in one file; one is left for the home page. */
export const SITEMAP_SIZE = 49_999;

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#38;/g, '&amp;');

/**
 * `page` undefined is /sitemap.xml: all addresses, or an index of /sitemap-N.xml when they do not fit in one
 * file. Returns null for a page that does not exist.
 */
export async function sitemapXml(siteUrl: string, page?: number, size = SITEMAP_SIZE): Promise<string | null> {
  const { db } = getDatabase();
  const { posts, mediaAssets } = schemaFor(db);
  // Members-only and password posts are not listed (nobody who is not allowed in can open them).
  const listed = and(eq(posts.status, 'published'), ne(posts.visibility, 'members'), ne(posts.visibility, 'password'));
  const [row] = await execAll(db.select({ total: count() }).from(posts).where(listed));
  const pages = Math.max(1, Math.ceil(Number(row?.total ?? 0) / size));
  const head = '<?xml version="1.0" encoding="UTF-8"?>';

  if (page === undefined && pages > 1) {
    const files = Array.from({ length: pages }, (_, i) => `<sitemap><loc>${siteUrl}/sitemap-${i + 1}.xml</loc></sitemap>`);
    return `${head}<sitemapindex ${NS}>${files.join('')}</sitemapindex>`;
  }
  const number = page ?? 1;
  if (number < 1 || number > pages) return null;

  const items = await execAll(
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
      .limit(size)
      .offset((number - 1) * size)
  );
  const { defaultLocale, supportedLocales } = await getLocaleConfig(db);
  const many = supportedLocales.length > 1;
  // The originals: a translation's address can depend on the slug of its original.
  const originals = new Map<string, TranslationItem[]>();
  if (many) {
    const rows = await execAll(
      db
        .select({ id: posts.id, locale: posts.locale, slug: posts.slug, title: posts.title, postTypeSlug: posts.postTypeSlug, status: posts.status, visibility: posts.visibility, group: posts.translationGroupId })
        .from(posts)
        .where(and(eq(posts.status, 'published'), eq(posts.locale, defaultLocale), isNotNull(posts.translationGroupId)))
    );
    for (const { group, ...t } of rows) originals.set(group!, [t]);
  }
  const urls = items.map((p) => {
    const locale = many && supportedLocales.includes(p.locale) ? p.locale : defaultLocale;
    const path = translationPath({ id: '', title: '', status: '', visibility: '', slug: p.slug, postTypeSlug: p.type, locale }, originals.get(p.group ?? '') ?? [], defaultLocale);
    const image =
      p.imageFile && p.imageMime?.startsWith('image/')
        ? `<image:image><image:loc>${escapeXml(`${siteUrl}/uploads/${p.imageFile.split('/').map(encodeURIComponent).join('/')}`)}</image:loc></image:image>`
        : '';
    return `<url><loc>${escapeXml(siteUrl + path)}</loc><lastmod>${escapeXml(p.updatedAt)}</lastmod>${image}</url>`;
  });
  const home = number === 1 ? `<url><loc>${escapeXml(`${siteUrl}/`)}</loc></url>` : '';
  return `${head}<urlset ${NS} ${IMAGE_NS}>${home}${urls.join('')}</urlset>`;
}
