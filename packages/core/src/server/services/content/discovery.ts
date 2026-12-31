/**
 * @module services/content/discovery.ts
 * @description Public discovery documents every site is expected to answer, built from site
 * settings only (no personal data): OpenSearch (`/opensearch.xml`, so browsers can offer the
 * site search), the web app manifest (`/manifest.webmanifest`, name/icon/brand colour for
 * "add to home screen"), `humans.txt`, the sitemap stylesheet (`/sitemap.xsl`, so a person
 * opening sitemap.xml sees a readable table) and oEmbed (`/oembed`, plus the WordPress-shaped
 * `/wp-json/oembed/1.0/embed`) so other sites/tools can describe a public post or page by its
 * address. oEmbed answers `type: "link"` only — Mayo has no embeddable iframe page, and a
 * link card (title, author, provider, thumbnail) is what link unfurlers need. Members-only,
 * password, draft and future-dated posts are indistinguishable from missing ones (404).
 */

import { and, eq, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';
import { getLocaleConfig } from './i18n-service.js';

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/[<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A `#rgb`/`#rrggbb` colour, or null — settings values are owner input, never printed raw. */
export function safeHexColor(value: string | null | undefined): string | null {
  const text = (value ?? '').trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(text) ? text.toLowerCase() : null;
}

function absolute(siteUrl: string, pathOrUrl: string | null | undefined): string | null {
  if (!pathOrUrl || !pathOrUrl.trim()) return null;
  try {
    const url = new URL(pathOrUrl.trim(), `${siteUrl.replace(/\/+$/, '')}/`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

const ICON_TYPES: Record<string, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

/** Icon entries for the manifest/OpenSearch from the owner's favicon/logo, de-duplicated. */
export function discoveryIcons(
  siteUrl: string,
  faviconUrl: string,
  logoUrl: string
): Array<{ src: string; type?: string; sizes: string; purpose: string }> {
  const seen = new Set<string>();
  const icons: Array<{ src: string; type?: string; sizes: string; purpose: string }> = [];
  for (const candidate of [faviconUrl, logoUrl, '/favicon.svg']) {
    const src = absolute(siteUrl, candidate);
    if (!src || seen.has(src)) continue;
    seen.add(src);
    const ext = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(src)?.[1]?.toLowerCase() ?? '';
    icons.push({ src, ...(ICON_TYPES[ext] ? { type: ICON_TYPES[ext] } : {}), sizes: ext === 'svg' ? 'any' : '512x512', purpose: 'any' });
    if (icons.length >= 4) break;
  }
  return icons;
}

/** OpenSearch description: the site search as a browser search engine (`/search?q=…`). */
export function openSearchXml(siteUrl: string, siteTitle: string, description: string, faviconUrl = ''): string {
  const base = siteUrl.replace(/\/+$/, '');
  const shortName = (siteTitle.trim() || 'Mayo').slice(0, 16);
  const icon = absolute(base, faviconUrl) ?? `${base}/favicon.svg`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">` +
    `<ShortName>${escapeXml(shortName)}</ShortName>` +
    `<Description>${escapeXml(description.trim() || `Search ${siteTitle.trim() || 'this site'}`)}</Description>` +
    `<InputEncoding>UTF-8</InputEncoding>` +
    `<Image width="16" height="16" type="image/svg+xml">${escapeXml(icon)}</Image>` +
    `<Url type="text/html" template="${escapeXml(base)}/search?q={searchTerms}"/>` +
    `<Url type="application/rss+xml" template="${escapeXml(base)}/feed.xml"/>` +
    `</OpenSearchDescription>`
  );
}

export interface ManifestSettings {
  siteTitle: string;
  siteTagline: string;
  brandName: string;
  primaryColor: string;
  logoUrl: string;
  faviconUrl: string;
}

/** Web app manifest: installable name/icon/colour, no service worker is claimed or implied. */
export function webManifest(siteUrl: string, settings: ManifestSettings): Record<string, unknown> {
  const base = siteUrl.replace(/\/+$/, '');
  const name = settings.brandName.trim() || settings.siteTitle.trim() || 'Mayo';
  const color = safeHexColor(settings.primaryColor) ?? '#2563eb';
  return {
    name,
    short_name: name.slice(0, 12),
    ...(settings.siteTagline.trim() ? { description: settings.siteTagline.trim().slice(0, 300) } : {}),
    id: `${base}/`,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    theme_color: color,
    background_color: '#ffffff',
    icons: discoveryIcons(base, settings.faviconUrl, settings.logoUrl),
  };
}

/** humans.txt: who/what, without naming any person or leaking a version. */
export function humansTxt(siteUrl: string, siteTitle: string, description: string): string {
  const base = siteUrl.replace(/\/+$/, '');
  const lines = [
    '/* SITE */',
    `Name: ${siteTitle.trim() || 'Mayo site'}`,
    ...(description.trim() ? [`Description: ${description.trim().slice(0, 300)}`] : []),
    `Home: ${base}/`,
    `Sitemap: ${base}/sitemap.xml`,
    `Feed: ${base}/feed.xml`,
    `Search: ${base}/search`,
    `Security: ${base}/.well-known/security.txt`,
    '',
    '/* TECHNOLOGY */',
    'CMS: Mayo (open source, MIT)',
    'Standards: HTML, CSS, RSS, Atom, JSON Feed, OpenSearch, oEmbed',
    '',
  ];
  return lines.join('\n');
}

/**
 * XSLT that renders sitemap.xml / a sitemap index as a readable table for people.
 * Crawlers ignore it. No scripts, no external assets.
 */
export function sitemapXsl(): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    `<xsl:output method="html" encoding="UTF-8" indent="yes"/>`,
    `<xsl:template match="/">`,
    `<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>`,
    `<title>Sitemap</title><style>body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.4rem;text-align:left;word-break:break-all}</style></head>`,
    `<body><h1>Sitemap</h1><p>Addresses this site offers to search engines.</p>`,
    `<table><thead><tr><th>Address</th><th>Last changed</th></tr></thead><tbody>`,
    `<xsl:for-each select="s:urlset/s:url | s:sitemapindex/s:sitemap"><tr>`,
    `<td><a href="{s:loc}"><xsl:value-of select="s:loc"/></a></td>`,
    `<td><xsl:value-of select="s:lastmod"/></td></tr></xsl:for-each>`,
    `</tbody></table></body></html>`,
    `</xsl:template></xsl:stylesheet>`,
  ].join('');
}

export interface OEmbedBody {
  type: 'link';
  version: '1.0';
  title: string;
  author_name?: string;
  author_url?: string;
  provider_name: string;
  provider_url: string;
  thumbnail_url?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
  cache_age: number;
}

/** oEmbed XML form of the same body (oEmbed spec §2.3: root `<oembed>`, one element per field). */
export function oEmbedXml(body: OEmbedBody): string {
  const fields = Object.entries(body)
    .map(([key, value]) => `<${key}>${escapeXml(String(value))}</${key}>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><oembed>${fields}</oembed>`;
}

/**
 * The path segments of a same-site address, or null when the address is missing, not
 * http(s), or belongs to another host. `requestOrigin` is accepted beside SITE_URL so a
 * site reached through a preview/proxy host still answers for its own addresses; the
 * canonical/provider addresses in the answer always use SITE_URL.
 */
export function oEmbedPathSegments(rawUrl: string | null | undefined, siteUrl: string, requestOrigin: string): string[] | null {
  if (!rawUrl || rawUrl.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const hosts = new Set<string>();
  for (const base of [siteUrl, requestOrigin]) {
    try {
      hosts.add(new URL(base).host.toLowerCase());
    } catch {
      /* an unusable base simply never matches */
    }
  }
  if (!hosts.has(parsed.host.toLowerCase())) return null;
  const segments = parsed.pathname.split('/').filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  return segments.length >= 1 && segments.length <= 3 ? segments : null;
}

/**
 * Describe one public post/page for oEmbed, or null (→ 404). Address shapes mirror the
 * public site: `/<page-slug>`, `/post/<slug>`, `/<type>/<slug>`, each optionally behind a
 * supported language prefix. Future-dated published posts stay hidden until their date,
 * exactly as in feeds/sitemap (round-5 rule, applied here from the start).
 */
export async function oEmbedDocument(
  siteUrl: string,
  siteTitle: string,
  rawUrl: string | null | undefined,
  requestOrigin: string,
  now = new Date()
): Promise<OEmbedBody | null> {
  let segments = oEmbedPathSegments(rawUrl, siteUrl, requestOrigin);
  if (!segments) return null;
  const { db } = getDatabase();
  const { posts, users, mediaAssets } = schemaFor(db);
  if (segments.length === 3) {
    const { supportedLocales } = await getLocaleConfig(db);
    if (!supportedLocales.includes(segments[0]!)) return null;
    segments = segments.slice(1);
  } else if (segments.length === 2) {
    // `/<locale>/<page-slug>` is a page in another language, not a type named like a locale,
    // when the first segment is a supported non-default locale and no such post type matches.
    const { defaultLocale, supportedLocales } = await getLocaleConfig(db);
    if (segments[0] !== defaultLocale && supportedLocales.includes(segments[0]!)) {
      const page = await findPublicPost(segments[1]!, 'page');
      if (page) return describe(page);
    }
  }
  const [type, slug] = segments.length === 1 ? ['page', segments[0]!] : [segments[0]!, segments[1]!];
  const row = await findPublicPost(slug, type);
  return row ? describe(row) : null;

  async function findPublicPost(slug: string, type: string) {
    return execGet(
      db
        .select({
          title: posts.title,
          publishedAt: posts.publishedAt,
          authorName: users.displayName,
          authorUsername: users.username,
          authorStatus: users.status,
          imageFile: mediaAssets.fileName,
          imageMime: mediaAssets.mimeType,
          imageWidth: mediaAssets.width,
          imageHeight: mediaAssets.height,
        })
        .from(posts)
        .innerJoin(users, eq(posts.authorId, users.id))
        .leftJoin(mediaAssets, eq(posts.featuredImageId, mediaAssets.id))
        .where(
          and(
            eq(posts.slug, slug),
            eq(posts.postTypeSlug, type),
            eq(posts.status, 'published'),
            ne(posts.visibility, 'members'),
            ne(posts.visibility, 'password')
          )
        )
    );
  }

  function describe(row: NonNullable<Awaited<ReturnType<typeof findPublicPost>>>): OEmbedBody | null {
    if (row.publishedAt && new Date(row.publishedAt).getTime() > now.getTime()) return null;
    const base = siteUrl.replace(/\/+$/, '');
    const body: OEmbedBody = {
      type: 'link',
      version: '1.0',
      title: row.title,
      provider_name: siteTitle.trim() || 'Mayo',
      provider_url: `${base}/`,
      cache_age: 3600,
    };
    if (row.authorName?.trim()) body.author_name = row.authorName.trim();
    // A suspended author's archive is unlisted; do not hand out its address either.
    if (row.authorStatus === 'active' && row.authorUsername) {
      body.author_url = `${base}/author/${encodeURIComponent(row.authorUsername)}`;
    }
    if (row.imageFile && row.imageMime?.startsWith('image/')) {
      body.thumbnail_url = `${base}/uploads/${row.imageFile.split('/').map(encodeURIComponent).join('/')}`;
      if (row.imageWidth) body.thumbnail_width = row.imageWidth;
      if (row.imageHeight) body.thumbnail_height = row.imageHeight;
    }
    return body;
  }
}
