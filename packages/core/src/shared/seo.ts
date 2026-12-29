/**
 * @module shared/seo.ts
 * @description Search-engine helpers shared by the server and the themes: structured data (JSON-LD), robots.txt,
 * breadcrumbs, previous / next page links and hreflang alternates.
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
    // The website is the same thing on every page: its address is the home page, not the page shown.
    url: origin ? `${origin}/` : page.url,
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
/** Known AI training/answer crawlers an owner can turn away in Settings (task 128). */
export const AI_CRAWLERS = ['GPTBot', 'ChatGPT-User', 'ClaudeBot', 'anthropic-ai', 'CCBot', 'Google-Extended', 'PerplexityBot', 'Bytespider', 'meta-externalagent'];

export function robotsTxt(siteUrl: string, allowIndexing = true, aiCrawlersAllowed = true): string {
  if (!allowIndexing) return ['User-agent: *', 'Disallow: /', ''].join('\n');
  const base = siteUrl.trim().replace(/\/+$/, '');
  const lines = ['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /api/', 'Disallow: /setup', 'Disallow: /search', ''];
  if (!aiCrawlersAllowed) {
    // A request, not a lock: well-behaved crawlers obey it, members-only pages are never listed either way.
    for (const bot of AI_CRAWLERS) lines.push(`User-agent: ${bot}`, 'Disallow: /', '');
  }
  lines.push(`Sitemap: ${base}/sitemap.xml`, '');
  return lines.join('\n');
}

/**
 * Open Graph locale (`og:locale`) from a page language: `pt-BR` → `pt_BR`, `en` → `en`.
 * Open Graph uses `language_TERRITORY` with an underscore; script subtags are dropped.
 * Returns null for anything that is not a valid language tag, so no bad meta is printed.
 */
export function toOgLocale(lang: string | null | undefined): string | null {
  if (!lang || !lang.trim()) return null;
  try {
    const loc = new Intl.Locale(lang.trim().replace(/_/g, '-'));
    return loc.region ? `${loc.language}_${loc.region}` : loc.language;
  } catch {
    return null;
  }
}

/** `og:locale` plus one `og:locale:alternate` per other translation (no duplicates, no invalid tags). */
export function ogLocales(lang: string | null | undefined, alternates: Array<{ locale: string }> = []): { locale: string | null; alternates: string[] } {
  const locale = toOgLocale(lang);
  const seen = new Set(locale ? [locale] : []);
  const others: string[] = [];
  for (const a of alternates) {
    if (a.locale === 'x-default') continue;
    const og = toOgLocale(a.locale);
    if (og && !seen.has(og)) {
      seen.add(og);
      others.push(og);
    }
  }
  return { locale, alternates: others };
}

export interface Crumb {
  name: string;
  /** Absolute address. */
  url: string;
}

/**
 * schema.org `BreadcrumbList` for a trail such as Home › Category › Post (first item first).
 * Items without a name or an http(s) address are dropped; null when fewer than two items are left.
 */
export function buildBreadcrumbJsonLd(items: Crumb[]): Record<string, unknown> | null {
  const valid = items.filter((c) => {
    if (!c || !c.name || !c.name.trim()) return false;
    try {
      const u = new URL(c.url);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  });
  if (valid.length < 2) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: valid.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name.trim(), item: c.url })),
  };
}

/**
 * `rel="prev"` / `rel="next"` addresses for a paged list (`?page=N`, page 1 without the parameter).
 * Other query parameters are kept; the hash is dropped. `page` below 1 counts as 1.
 */
export function pagedLinks(url: string | URL, page: number | null | undefined, hasNextPage: boolean | null | undefined): { prev: string | null; next: string | null } {
  let base: URL;
  try {
    base = new URL(String(url));
  } catch {
    return { prev: null, next: null };
  }
  base.hash = '';
  const current = Math.max(1, Math.floor(Number(page) || 1));
  const at = (n: number): string => {
    const u = new URL(base.href);
    if (n <= 1) u.searchParams.delete('page');
    else u.searchParams.set('page', String(n));
    return u.href;
  };
  return { prev: current > 1 ? at(current - 1) : null, next: hasNextPage ? at(current + 1) : null };
}

/**
 * hreflang alternates plus an `x-default` entry that points to the translation in the site's default language.
 * Unchanged when there is no default-language translation, fewer than two alternates, or an `x-default` already.
 */
export function withXDefault<T extends { locale: string; href: string }>(alternates: T[], defaultLocale: string): Array<T | { locale: string; href: string }> {
  if (alternates.length < 2 || alternates.some((a) => a.locale === 'x-default')) return alternates;
  const main = alternates.find((a) => a.locale === defaultLocale);
  return main ? [...alternates, { locale: 'x-default', href: main.href }] : alternates;
}
