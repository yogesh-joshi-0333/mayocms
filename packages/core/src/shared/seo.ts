/**
 * @module shared/seo.ts
 * @description Search-engine helpers shared by the server and the themes: structured data (JSON-LD) and robots.txt.
 */

export interface PageSeo {
  type: 'website' | 'article';
  title: string;
  description?: string;
  /** The page's canonical address. */
  url: string;
  siteTitle: string;
  publishedAt?: string | null;
  modifiedAt?: string | null;
  authorName?: string;
  /** Absolute image address. */
  image?: string | null;
  /** Absolute address of the site logo, for the publisher of an article. */
  logoUrl?: string | null;
}

/** schema.org JSON-LD for a page: an Article for posts, a WebSite with a site-search action for everything else. */
export function buildJsonLd(page: PageSeo): Record<string, unknown> {
  if (page.type === 'article') {
    return {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: page.title,
      description: page.description || undefined,
      datePublished: page.publishedAt ?? undefined,
      dateModified: page.modifiedAt ?? page.publishedAt ?? undefined,
      image: page.image ? [page.image] : undefined,
      mainEntityOfPage: { '@type': 'WebPage', '@id': page.url },
      author: page.authorName ? { '@type': 'Person', name: page.authorName } : undefined,
      publisher: {
        '@type': 'Organization',
        name: page.siteTitle,
        logo: page.logoUrl ? { '@type': 'ImageObject', url: page.logoUrl } : undefined,
      },
    };
  }
  const origin = (() => {
    try {
      return new URL(page.url).origin;
    } catch {
      return null;
    }
  })();
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: page.siteTitle,
    description: page.description || undefined,
    url: page.url,
    potentialAction: origin
      ? { '@type': 'SearchAction', target: `${origin}/search?q={search_term_string}`, 'query-input': 'required name=search_term_string' }
      : undefined,
  };
}

/** JSON-LD as safe text for a `<script>` tag: `<` is escaped so the data can never end the tag. */
export function jsonLdScript(data: Record<string, unknown>): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

/**
 * robots.txt: crawl the public site, stay out of the admin, the API and the setup wizard, point to the sitemap.
 * With indexing switched off in the settings, everything is disallowed and there is no sitemap to offer.
 */
export function robotsTxt(siteUrl: string, allowIndexing = true): string {
  if (!allowIndexing) return ['User-agent: *', 'Disallow: /', ''].join('\n');
  const base = siteUrl.trim().replace(/\/+$/, '');
  return ['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /api/', 'Disallow: /setup', 'Disallow: /search', '', `Sitemap: ${base}/sitemap.xml`, ''].join('\n');
}
