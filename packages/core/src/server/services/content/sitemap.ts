/**
 * @module services/content/sitemap.ts
 * @description sitemap.xml: every public published post. Reads only addresses and dates, so large sites stay
 * fast, and splits into several files behind an index past the sitemap protocol's limit per file.
 */

import { and, asc, count, eq, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
/** The protocol allows 50,000 addresses in one file; one is left for the home page. */
export const SITEMAP_SIZE = 49_999;

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#38;/g, '&amp;');

/**
 * `page` undefined is /sitemap.xml: all addresses, or an index of /sitemap-N.xml when they do not fit in one
 * file. Returns null for a page that does not exist.
 */
export async function sitemapXml(siteUrl: string, page?: number, size = SITEMAP_SIZE): Promise<string | null> {
  const { db } = getDatabase();
  const { posts } = schemaFor(db);
  const listed = and(eq(posts.status, 'published'), ne(posts.visibility, 'members'));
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
      .select({ type: posts.postTypeSlug, slug: posts.slug, updatedAt: posts.updatedAt })
      .from(posts)
      .where(listed)
      // The id keeps the files stable: an address must not move between them while a crawler reads them.
      .orderBy(asc(posts.createdAt), asc(posts.id))
      .limit(size)
      .offset((number - 1) * size)
  );
  const urls = items.map((p) => {
    const path = p.type === 'page' ? `/${p.slug}` : `/${p.type}/${p.slug}`;
    return `<url><loc>${escapeXml(siteUrl + path)}</loc><lastmod>${escapeXml(p.updatedAt)}</lastmod></url>`;
  });
  const home = number === 1 ? `<url><loc>${escapeXml(`${siteUrl}/`)}</loc></url>` : '';
  return `${head}<urlset ${NS}>${home}${urls.join('')}</urlset>`;
}
