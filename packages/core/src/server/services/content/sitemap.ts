/**
 * @module services/content/sitemap.ts
 * @description sitemap.xml: every public published post, plus addresses plugins add through
 * the `sitemap_urls` filter (permission `hooks:sitemap_urls`, e.g. a shop's product pages).
 * Reads only addresses and dates, so large sites stay fast, and splits into several files
 * behind an index past the sitemap protocol's limit per file. A post's featured image is
 * listed as an image sitemap entry (`<image:image>`) so search engines can find it.
 */

import { and, asc, count, eq, isNotNull, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { safeSitePath } from '../../../shared/seo.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { getLocaleConfig, translationPath, type TranslationItem } from './i18n-service.js';
import { isReservedPath } from './redirect-service.js';

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const IMAGE_NS = 'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"';
/** The protocol allows 50,000 addresses in one file; one is left for the home page. */
export const SITEMAP_SIZE = 49_999;
/** Most addresses plugins may add together; the rest are left out, never an error. */
export const SITEMAP_PLUGIN_MAX = 10_000;

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#38;/g, '&amp;');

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

async function pluginUrls(): Promise<SitemapPluginUrl[]> {
  try {
    return parseSitemapPluginUrls(await pluginEngine.filters.apply('sitemap_urls', [] as unknown[]));
  } catch {
    return [];
  }
}

/**
 * `page` undefined is /sitemap.xml: all addresses, or an index of /sitemap-N.xml when they do not fit in one
 * file. Returns null for a page that does not exist. Plugin addresses stand after the posts and
 * count towards the pages, so every address is in exactly one file.
 */
export async function sitemapXml(siteUrl: string, page?: number, size = SITEMAP_SIZE): Promise<string | null> {
  const { db } = getDatabase();
  const { posts, mediaAssets } = schemaFor(db);
  // Members-only and password posts are not listed (nobody who is not allowed in can open them).
  const listed = and(eq(posts.status, 'published'), ne(posts.visibility, 'members'), ne(posts.visibility, 'password'));
  const [row] = await execAll(db.select({ total: count() }).from(posts).where(listed));
  const postTotal = Number(row?.total ?? 0);
  const extra = await pluginUrls();
  const pages = Math.max(1, Math.ceil((postTotal + extra.length) / size));
  const head = '<?xml version="1.0" encoding="UTF-8"?>';

  if (page === undefined && pages > 1) {
    const files = Array.from({ length: pages }, (_, i) => `<sitemap><loc>${siteUrl}/sitemap-${i + 1}.xml</loc></sitemap>`);
    return `${head}<sitemapindex ${NS}>${files.join('')}</sitemapindex>`;
  }
  const number = page ?? 1;
  if (number < 1 || number > pages) return null;
  const start = (number - 1) * size;
  const end = start + size;

  const items =
    start < postTotal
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
            .limit(Math.min(size, postTotal - start))
            .offset(start)
        )
      : [];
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
  const extraHere = extra.slice(Math.max(0, start - postTotal), Math.max(0, end - postTotal));
  for (const e of extraHere) {
    const image = e.image
      ? `<image:image><image:loc>${escapeXml(e.image.startsWith('/') ? siteUrl + e.image : e.image)}</image:loc></image:image>`
      : '';
    urls.push(`<url><loc>${escapeXml(siteUrl + e.path)}</loc>${e.lastmod ? `<lastmod>${escapeXml(e.lastmod)}</lastmod>` : ''}${image}</url>`);
  }
  const home = number === 1 ? `<url><loc>${escapeXml(`${siteUrl}/`)}</loc></url>` : '';
  return `${head}<urlset ${NS} ${IMAGE_NS}>${home}${urls.join('')}</urlset>`;
}
