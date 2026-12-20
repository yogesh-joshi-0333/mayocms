/**
 * @module services/content/canonical-url.ts
 * @description The one public address of a page, built from the configured SITE_URL and not from the
 * request: behind a proxy or a preview host the request shows an internal address, and search engines
 * must be told the real one (`<link rel="canonical">`, `og:url`).
 */

/** `siteUrl` + the page's path. Tracking and filter parameters are dropped; only a page number past 1 is kept. */
export function canonicalUrl(siteUrl: string, pathname: string, search = ''): string {
  const base = siteUrl.trim().replace(/\/+$/, '');
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const page = Number.parseInt(new URLSearchParams(search).get('page') ?? '', 10);
  return `${base}${path}${Number.isInteger(page) && page > 1 ? `?page=${page}` : ''}`;
}
