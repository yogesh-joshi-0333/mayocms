/**
 * @module shared/seo.ts
 * @description Search-engine helpers shared by the server and the themes: structured data (JSON-LD), robots.txt,
 * breadcrumbs, previous / next page links and hreflang alternates.
 */

import { stripTags } from './strip-tags.js';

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
  /** Absolute address of the author's archive. */
  authorUrl?: string | null;
  /** Absolute image address. */
  image?: string | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
  imageAlt?: string | null;
  /** BCP 47 language of the page, printed as `inLanguage`. */
  language?: string | null;
  keywords?: string[];
  /** Absolute address of the site logo, for the publisher of an article. */
  logoUrl?: string | null;
  /** First category of an article, printed as `articleSection` and `article:section`. */
  section?: string | null;
  /** Words in the article body, when the caller counted them. */
  wordCount?: number | null;
  /** Approved comments on the article; printed as commentCount + discussionUrl when a sane count. */
  commentCount?: number;
}

export interface SiteEntityIds {
  home: string;
  website: string;
  organization: string;
  webpage: string;
  article: string;
  primaryImage: string;
}

/**
 * Stable schema.org entity ids for a page, derived from its canonical address:
 * the website and its publisher are the same entities on every page, so search
 * engines can join an article, its site and its publisher into one graph.
 * Null for anything that is not an http(s) address.
 */
export function siteEntityIds(url: string): SiteEntityIds | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  parsed.hash = '';
  const webpage = parsed.href;
  const home = `${parsed.origin}/`;
  return {
    home,
    website: `${home}#website`,
    organization: `${home}#organization`,
    webpage,
    article: `${webpage}#article`,
    primaryImage: `${webpage}#primaryimage`,
  };
}

/** The `twitter:domain` value for a canonical address: its host, or null for junk. */
export function twitterDomain(url: string): string | null {
  const ids = siteEntityIds(url);
  return ids ? new URL(ids.home).host : null;
}

/**
 * The OAuth/OpenID Connect discovery documents (RFC 8414, RFC 9728, OpenID
 * Connect Discovery). Mayo runs no authorization server — sign-in is its own
 * session and application passwords — so core answers these itself instead of
 * letting a themed 404 page confuse a probing client. The two OAuth documents
 * may carry the resource/issuer path after the well-known prefix.
 */
export function isAuthDiscoveryPath(path: string): boolean {
  const p = path.toLowerCase();
  if (p === '/.well-known/openid-configuration') return true;
  const match = /^\/\.well-known\/oauth-(?:authorization-server|protected-resource)(?:\/(.+))?$/.exec(p);
  if (!match) return false;
  const suffix = match[1];
  if (suffix === undefined) return true;
  return /^[a-z0-9._~/-]+$/.test(suffix) && !suffix.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
}

/**
 * A datetime for structured data and feeds, or null for junk. A value with a zone is kept
 * as written; a database timestamp without one (`2026-12-25 10:00:00`, the SQLite/MySQL
 * `CURRENT_TIMESTAMP` shape) is UTC, so it is read as UTC — never as the server's local
 * time, which would move the published moment by the time-zone offset.
 */
export function seoDateTime(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  // The day must exist: Date would quietly roll 2026-02-30 into March.
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!day) return null;
  const roundTrip = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
  if (roundTrip.getUTCFullYear() !== Number(day[1]) || roundTrip.getUTCMonth() !== Number(day[2]) - 1 || roundTrip.getUTCDate() !== Number(day[3])) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)$/.exec(text);
  if (naive) {
    const parsed = new Date(`${naive[1]}T${naive[2]}Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(text)) {
    // PostgreSQL writes `+00` and microseconds; Date reads neither, so the
    // zone is spelled out and the fraction trimmed only for the check.
    const iso = text.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2').replace(/([+-]\d{2})$/, '$1:00');
    const check = iso.replace(/\.(\d{3})\d+/, '.$1');
    return Number.isNaN(Date.parse(check)) ? null : iso;
  }
  return null;
}

/** An http(s) address for structured data, or null: no `javascript:`, `data:` or relative junk. */
export function seoHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Calendar/contacts/mail discovery addresses (RFC 6764, RFC 8620). Mayo runs no such
 * service, so core answers them itself instead of a themed page a probing client
 * cannot read; every other `/.well-known/` address stays the site's own.
 */
export const SERVICE_DISCOVERY_PATHS = ['/.well-known/caldav', '/.well-known/carddav', '/.well-known/jmap'] as const;

export function isServiceDiscoveryPath(path: string): boolean {
  const p = path.toLowerCase().replace(/\/+$/, '');
  return (SERVICE_DISCOVERY_PATHS as readonly string[]).includes(p);
}

/** schema.org JSON-LD for a page: an Article for posts, a WebSite with a site-search action for everything else. */
export function buildJsonLd(page: PageSeo): Record<string, unknown> {
  const ids = siteEntityIds(page.url);
  const cleanLogo = seoHttpUrl(page.logoUrl);
  // A junk logo value stays plain; no logo at all still names the publisher entity.
  const publisherIds = ids && (!page.logoUrl?.trim() || cleanLogo) ? ids : null;
  const publisher = {
    ...(publisherIds ? { '@id': publisherIds.organization } : {}),
    '@type': 'Organization',
    name: page.siteTitle,
    ...(publisherIds ? { url: publisherIds.home } : {}),
    logo: cleanLogo ? { '@type': 'ImageObject', url: cleanLogo } : undefined,
  };
  if (page.type === 'article') {
    const published = seoDateTime(page.publishedAt);
    const image = seoHttpUrl(page.image);
    return {
      '@context': 'https://schema.org',
      '@type': 'Article',
      ...(ids ? { '@id': ids.article, isPartOf: { '@id': ids.website } } : {}),
      headline: page.title,
      description: page.description?.trim() ? page.description : undefined,
      datePublished: published ?? undefined,
      dateModified: seoDateTime(page.modifiedAt) ?? published ?? undefined,
      image: image ? [imageObject({ ...page, image })] : undefined,
      ...(image ? { thumbnailUrl: image } : {}),
      ...(image && ids ? { primaryImageOfPage: { '@type': 'ImageObject', '@id': `${page.url}#primaryimage`, url: image } } : {}),
      mainEntityOfPage: { '@type': 'WebPage', '@id': page.url },
      ...(validLanguage(page.language) ? { inLanguage: validLanguage(page.language) } : {}),
      ...(keywordText(page.keywords) ? { keywords: keywordText(page.keywords) } : {}),
      ...(page.section?.trim() ? { articleSection: page.section.trim().slice(0, 100) } : {}),
      ...(typeof page.wordCount === 'number' && Number.isFinite(page.wordCount) && page.wordCount > 0 ? { wordCount: Math.trunc(page.wordCount) } : {}),
      isAccessibleForFree: true,
      ...(Number.isInteger(page.commentCount) && (page.commentCount ?? -1) >= 0 ? {
        commentCount: page.commentCount,
        discussionUrl: `${page.url}#comments`,
        interactionStatistic: [{ '@type': 'InteractionCounter', interactionType: 'https://schema.org/CommentAction', userInteractionCount: page.commentCount }],
      } : {}),
      author: page.authorName?.trim() ? { '@type': 'Person', name: page.authorName.trim(), ...(seoHttpUrl(page.authorUrl) ? { url: seoHttpUrl(page.authorUrl) } : {}) } : undefined,
      publisher,
    };
  }
  const origin = ids ? new URL(ids.home).origin : null;
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    ...(ids ? { '@id': ids.website } : {}),
    name: page.siteTitle,
    ...(page.description?.trim() ? { description: page.description.trim() } : {}),
    ...(page.language?.trim() ? { inLanguage: page.language.trim() } : {}),
    // The website is the same thing on every page: its address is the home page, not the page shown.
    url: ids ? ids.home : page.url,
    publisher,
    potentialAction: origin
      ? {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${origin}/search?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        }
      : undefined,
  };
}

/** Plain product fields a plugin page may give (S4). Core builds the JSON-LD; raw script text is never accepted. */
export interface ProductSeo {
  name: string;
  description?: string;
  /** Absolute address of the product page. */
  url: string;
  /** Absolute image address. */
  image?: string | null;
  sku?: string;
  brand?: string;
  /** The price a visitor sees, as a number or a plain decimal string ("499.00"). Never negative. */
  price: number | string;
  /** ISO 4217 code, e.g. "INR". */
  currency: string;
  availability: 'in_stock' | 'out_of_stock' | 'preorder';
  ratingValue?: number;
  reviewCount?: number;
}

function validLanguage(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  try { return new Intl.Locale(value.trim().replace(/_/g, '-')).toString(); } catch { return null; }
}
function keywordText(keywords: string[] | undefined): string | undefined {
  const clean = [...new Set((keywords ?? []).map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean))].slice(0, 20);
  return clean.length ? clean.join(', ') : undefined;
}
/** The article image as an ImageObject when its size is known (search engines prefer it), else the plain address. */
function imageObject(page: PageSeo): Record<string, unknown> | string {
  const width = Number.isInteger(page.imageWidth) && (page.imageWidth ?? 0) > 0 ? page.imageWidth : null;
  const height = Number.isInteger(page.imageHeight) && (page.imageHeight ?? 0) > 0 ? page.imageHeight : null;
  if (!width && !height && !page.imageAlt?.trim()) return page.image!;
  return {
    '@type': 'ImageObject', url: page.image,
    ...(width ? { width } : {}), ...(height ? { height } : {}),
    ...(page.imageAlt?.trim() ? { caption: page.imageAlt.trim().slice(0, 300) } : {}),
  };
}

const AVAILABILITY = {
  in_stock: 'https://schema.org/InStock',
  out_of_stock: 'https://schema.org/OutOfStock',
  preorder: 'https://schema.org/PreOrder',
} as const;

/** A price as "499.00", or null when it is not a plain non-negative amount. */
export function formatSeoPrice(price: number | string): string | null {
  const text = typeof price === 'number' ? (Number.isFinite(price) ? String(price) : '') : typeof price === 'string' ? price.trim() : '';
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  return `${whole!.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(2, '0')}`;
}

/**
 * schema.org Product + Offer JSON-LD from plain fields, or null when a required field is
 * wrong (bad price, currency, name or address): no structured data is better than wrong
 * structured data. An aggregate rating is added only for a sane value with real reviews.
 */
export function buildProductJsonLd(product: ProductSeo): Record<string, unknown> | null {
  const name = typeof product?.name === 'string' ? product.name.trim() : '';
  const price = formatSeoPrice(product?.price);
  const currency = typeof product?.currency === 'string' ? product.currency.trim().toUpperCase() : '';
  let url: string | null = null;
  try {
    const parsed = new URL(product.url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed.href;
  } catch {
    url = null;
  }
  if (!name || !price || !/^[A-Z]{3}$/.test(currency) || !url || !(product.availability in AVAILABILITY)) return null;
  const rating =
    typeof product.ratingValue === 'number' &&
    product.ratingValue >= 1 &&
    product.ratingValue <= 5 &&
    typeof product.reviewCount === 'number' &&
    Number.isInteger(product.reviewCount) &&
    product.reviewCount > 0
      ? { '@type': 'AggregateRating', ratingValue: product.ratingValue, reviewCount: product.reviewCount }
      : undefined;
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name,
    ...(product.description?.trim() ? { description: product.description.trim() } : {}),
    ...(product.image ? { image: [product.image] } : {}),
    ...(product.sku?.trim() ? { sku: product.sku.trim() } : {}),
    ...(product.brand?.trim() ? { brand: { '@type': 'Brand', name: product.brand.trim() } } : {}),
    ...(rating ? { aggregateRating: rating } : {}),
    offers: {
      '@type': 'Offer',
      url,
      price,
      priceCurrency: currency,
      availability: AVAILABILITY[product.availability],
    },
  };
}

/** A same-site path ("/shop/mug"), never protocol-relative, backslashed or with spaces/markup. */
export function safeSitePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  if (path.length > 500 || !/^\/(?!\/)[^\s\\<>"']*$/.test(path) || path.includes('..')) return null;
  return path;
}

/** Checked SEO a plugin page gave, carried on the page DTO; addresses stay same-site paths until the head is built. */
export interface PluginPageSeoData {
  /** Picture for shared links. Not `ogImage`: themes print that one as the cover of the page. */
  image: string | null;
  canonicalPath: string | null;
  product: Omit<ProductSeo, 'url'> | null;
  breadcrumbs: Array<{ name: string; path: string }>;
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
export const AI_CRAWLERS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-User',
  'Claude-SearchBot',
  'anthropic-ai',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
  'Amazonbot',
  'meta-externalagent',
  'meta-externalfetcher',
  'FacebookBot',
  'Bytespider',
  'CCBot',
  'cohere-ai',
  'Diffbot',
  'ImagesiftBot',
  'Omgilibot',
  'Timpibot',
  'YouBot',
  'AI2Bot',
  'DuckAssistBot',
  'MistralAI-User',
  'PanguBot',
  'Webzio-Extended',
];

/**
 * The use a crawler may make of a page once fetched (Content Signals, contentsignals.org):
 * search listings, feeding an AI answer (`ai-input`) and AI training (`ai-train`), each
 * yes or no. It mirrors the two owner switches and nothing else: indexing off grants no
 * use at all, and turning AI crawlers away refuses both AI uses while search stays welcome.
 */
export function contentSignal(allowIndexing = true, aiCrawlersAllowed = true): string {
  if (!allowIndexing) return 'search=no, ai-input=no, ai-train=no';
  return aiCrawlersAllowed ? 'search=yes, ai-input=yes, ai-train=yes' : 'search=yes, ai-input=no, ai-train=no';
}

/**
 * `/ai.txt`: the training/use preference in the robots-style file dataset builders read
 * when media is downloaded. Same two owner switches as robots.txt, so the files can
 * never disagree; a request well-behaved tools obey, not a lock.
 */
export function aiTxt(allowIndexing = true, aiCrawlersAllowed = true, blockedAiCrawlers: string[] = []): string {
  const allowed = allowIndexing && aiCrawlersAllowed;
  const lines = [
    '# ai.txt — whether this site may be used to train or feed AI models.',
    '# Mirrors the owner settings that also write robots.txt.',
    'User-Agent: *',
    allowed ? 'Allow: /' : 'Disallow: /',
    '',
  ];
  // Crawlers blocked one by one (task 128) are named here too, so ai.txt
  // never invites a crawler robots.txt turned away.
  if (allowed) {
    for (const bot of AI_CRAWLERS.filter((name) => blockedAiCrawlers.includes(name))) {
      lines.push(`User-Agent: ${bot}`, 'Disallow: /', '');
    }
  }
  return lines.join('\n');
}

/**
 * True when this user agent is an AI crawler the owner turned away (task 128):
 * every known one when the general switch is off, or the ones blocked one by
 * one. The name must stand alone (not inside another word), so a lookalike
 * agent string is not mistaken for the crawler. A request, not a lock: a
 * crawler can claim any name, exactly as with robots.txt.
 */
export function isBlockedAiCrawler(
  userAgent: string | undefined,
  aiCrawlersAllowed = true,
  blockedAiCrawlers: string[] = []
): boolean {
  if (!userAgent) return false;
  const blocked = !aiCrawlersAllowed ? AI_CRAWLERS : AI_CRAWLERS.filter((bot) => blockedAiCrawlers.includes(bot));
  return blocked.some((bot) => new RegExp(`(?<![A-Za-z0-9])${bot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'i').test(userAgent));
}

export function robotsTxt(siteUrl: string, allowIndexing = true, aiCrawlersAllowed = true, blockedAiCrawlers: string[] = []): string {
  if (!allowIndexing) return ['User-agent: *', `Content-Signal: ${contentSignal(false, aiCrawlersAllowed)}`, 'Disallow: /', ''].join('\n');
  const base = siteUrl.trim().replace(/\/+$/, '');
  const lines = [
    'User-agent: *',
    `Content-Signal: ${contentSignal(true, aiCrawlersAllowed)}`,
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /api/',
    'Disallow: /setup',
    'Disallow: /search',
    'Disallow: /oembed',
    'Disallow: /wp-json/oembed/',
    'Disallow: /*?mayo_preview=',
    'Disallow: /__preview',
    'Disallow: /__mayo/',
    '',
  ];
  const blocked = !aiCrawlersAllowed ? AI_CRAWLERS : AI_CRAWLERS.filter((bot) => blockedAiCrawlers.includes(bot));
  if (blocked.length > 0) {
    // A request, not a lock: well-behaved crawlers obey it, members-only pages are never listed either way.
    for (const bot of blocked) lines.push(`User-agent: ${bot}`, 'Disallow: /', '');
  }
  lines.push(`Sitemap: ${base}/sitemap.xml`, `Sitemap: ${base}/sitemap-news.xml`, '');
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

/** Per-post/term robots values an owner may set (task 116). Null = follow the site default. */
export const SEO_ROBOTS_VALUES = ['noindex', 'noindex, follow', 'noindex, nofollow', 'nofollow'] as const;
export type SeoRobots = (typeof SEO_ROBOTS_VALUES)[number];

/** A stored robots value, checked against the closed set; anything else (incl. "index, follow") is null. */
export function normalizeSeoRobots(value: unknown): SeoRobots | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase().replace(/\s*,\s*/g, ', ');
  return (SEO_ROBOTS_VALUES as readonly string[]).includes(v) ? (v as SeoRobots) : null;
}

export function isNoindexRobots(value: unknown): boolean {
  const v = normalizeSeoRobots(value);
  return v !== null && v.startsWith('noindex');
}

/** Text cut to at most `max` characters at a word boundary, with an ellipsis when cut. */
export function truncateSeoText(text: string, max = 155): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/**
 * Meta description fallback chain (task 116): the post's own SEO description,
 * then its excerpt (cut to 155), then the site tagline. Null when none is set.
 */
export function resolveSeoDescription(input: {
  seoDescription?: string | null;
  excerpt?: string | null;
  tagline?: string | null;
}): string | null {
  if (input.seoDescription?.trim()) return input.seoDescription.trim();
  if (input.excerpt?.trim()) return truncateSeoText(input.excerpt, 155);
  if (input.tagline?.trim()) return input.tagline.trim();
  return null;
}

/**
 * A canonical override an owner typed: an absolute http(s) address or a same-site
 * path, returned as typed (trimmed). Anything else (javascript:, protocol-relative,
 * markup, credentials) is null, so a bad value can never reach the head.
 */
export function normalizeCanonicalOverride(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > 500 || /[\s<>"']/.test(v)) return null;
  if (v.startsWith('/')) return safeSitePath(v);
  try {
    const u = new URL(v);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** Words in plain text (Unicode-aware, so Gujarati/Hindi articles count like English ones). */
export function countWords(text: string | null | undefined): number {
  if (!text) return 0;
  const words = text.match(/[\p{L}\p{M}\p{N}]+(?:['’\-][\p{L}\p{M}\p{N}]+)*/gu);
  return words ? words.length : 0;
}

/** Feed addresses of one archive (`/category/news/feed.xml` …), or null when that archive has no feed. */
export interface ArchiveFeedPaths {
  rss: string;
  atom: string;
  json: string;
}

export function archiveFeedPaths(kind: string, slug: string | null | undefined): ArchiveFeedPaths | null {
  if (kind !== 'category' && kind !== 'tag' && kind !== 'author') return null;
  const clean = typeof slug === 'string' ? slug.trim() : '';
  if (!clean || clean.includes('/')) return null;
  const base = `/${kind}/${encodeURIComponent(clean)}`;
  return { rss: `${base}/feed.xml`, atom: `${base}/feed.atom`, json: `${base}/feed.json` };
}

/**
 * Robots directive for an archive page: an empty category/tag/author/type archive is a thin
 * page search engines should skip (it is already left out of the sitemap), while its links
 * stay followable. An archive with posts, or an unknown count, gets no directive.
 */
export function emptyArchiveRobots(itemCount: number | null | undefined): string | null {
  return itemCount === 0 ? 'noindex, follow' : null;
}

/** The public address of a post/page, for a canonical that must name the real page (never a preview address). */
export function postSeoPath(postTypeSlug: string, slug: string): string {
  const clean = encodeURIComponent(slug);
  return postTypeSlug === 'page' ? `/${clean}` : `/${encodeURIComponent(postTypeSlug)}/${clean}`;
}

/**
 * The one canonical form of a public address, or null when the address already is it:
 * duplicate and trailing slashes come off (`//category//news//` → `/category/news`),
 * an `index.html` tail names its folder, and a `page` parameter naming the first
 * page (or junk) is dropped — each of those is otherwise a second, duplicate copy
 * of the same page for search engines. Core mounts (`/admin`, `/api`, uploads…)
 * and search addresses are never rewritten: they are not public pages.
 */
const CANONICAL_SKIP_PREFIXES = ['/admin', '/admin-assets', '/api', '/setup', '/uploads', '/wp-json', '/_astro', '/theme-assets', '/plugin-assets', '/__mayo'];
export function canonicalPathRedirect(pathname: string, search = ''): string | null {
  if (!pathname.startsWith('/') || pathname.startsWith('/search')) return null;
  const lower = pathname.toLowerCase();
  if (CANONICAL_SKIP_PREFIXES.some((p) => lower === p || lower.startsWith(`${p}/`))) return null;
  let path = pathname.replace(/\/{2,}/g, '/');
  path = path.replace(/\/index\.html?$/i, '') || '/';
  if (path.length > 1) path = path.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const page = params.get('page');
  if (page !== null) {
    const n = Number(page);
    if (!Number.isInteger(n) || n <= 1) params.delete('page');
    else if (page !== String(n)) params.set('page', String(n));
  }
  const query = params.toString();
  const target = query ? `${path}?${query}` : path;
  const current = search ? `${pathname}${search.startsWith('?') ? search : `?${search}`}` : pathname;
  return target === current ? null : target;
}

/** A meta description a search engine can use: plain text, one line, cut at a word boundary. */
export function cleanMetaDescription(text: string | null | undefined, max = 160): string {
  if (!text) return '';
  const plain = stripTags(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const atWord = cut.lastIndexOf(' ');
  return `${(atWord > max * 0.6 ? cut.slice(0, atWord) : cut).trimEnd()}…`;
}

/** A large Twitter card needs a picture; without one the small summary card is the honest ask. */
export function twitterCardType(image: string | null | undefined): 'summary_large_image' | 'summary' {
  return image && image.trim() ? 'summary_large_image' : 'summary';
}

const httpUrl = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
};

/** schema.org CollectionPage for a category, tag or post-type archive, listing the posts on it. */
export function buildCollectionJsonLd(page: {
  name: string;
  description?: string | null;
  url: string;
  siteTitle: string;
  items: Array<{ name: string; url: string }>;
}): Record<string, unknown> {
  const items = page.items.filter((i) => i.name?.trim() && httpUrl(i.url));
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: page.name,
    description: page.description?.trim() ? cleanMetaDescription(page.description) : undefined,
    url: page.url,
    isPartOf: { '@type': 'WebSite', name: page.siteTitle, url: httpUrl(page.url) ? `${new URL(page.url).origin}/` : undefined },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: items.length,
      itemListElement: items.map((i, n) => ({ '@type': 'ListItem', position: n + 1, name: i.name.trim(), url: i.url })),
    },
  };
}

/** schema.org ProfilePage for an author archive. Public fields only: name, username, picture — never an email. */
export function buildProfileJsonLd(page: {
  name: string;
  username: string;
  url: string;
  siteTitle: string;
  image?: string | null;
}): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    name: page.name,
    url: page.url,
    isPartOf: { '@type': 'WebSite', name: page.siteTitle, url: httpUrl(page.url) ? `${new URL(page.url).origin}/` : undefined },
    mainEntity: {
      '@type': 'Person',
      name: page.name,
      alternateName: page.username,
      url: page.url,
      image: httpUrl(page.image) ?? undefined,
    },
  };
}

/** A date archive address (`/2026`, `/2026/12`, `/2026/12/31`): the period it lists, half-open `[from, to)`. */
export interface DateArchive {
  year: number;
  month?: number;
  day?: number;
  /** Canonical path, zero-padded month/day. */
  path: string;
  /** First day of the period, `YYYY-MM-DD` (compared against `published_at` text). */
  from: string;
  /** First day after the period, `YYYY-MM-DD`. */
  to: string;
  /** Human label, e.g. "December 2026" or "31 December 2026". */
  label: string;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad2 = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`;

/**
 * The date archive a path names, or null when it is not one: a four-digit year, an optional
 * zero-padded month and day, and a real calendar date (`/2026/02/30` is not an archive).
 */
export function dateArchiveOf(segments: string[]): DateArchive | null {
  if (segments.length < 1 || segments.length > 3) return null;
  if (!/^\d{4}$/.test(segments[0]!)) return null;
  const year = Number(segments[0]);
  if (year < 1970 || year > 2100) return null;
  if (segments.length === 1) {
    return { year, path: `/${year}`, from: ymd(year, 1, 1), to: ymd(year + 1, 1, 1), label: String(year) };
  }
  if (!/^\d{2}$/.test(segments[1]!)) return null;
  const month = Number(segments[1]);
  if (month < 1 || month > 12) return null;
  if (segments.length === 2) {
    const to = month === 12 ? ymd(year + 1, 1, 1) : ymd(year, month + 1, 1);
    return { year, month, path: `/${year}/${pad2(month)}`, from: ymd(year, month, 1), to, label: `${MONTH_NAMES[month - 1]} ${year}` };
  }
  if (!/^\d{2}$/.test(segments[2]!)) return null;
  const day = Number(segments[2]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const next = new Date(date.getTime() + 86_400_000);
  return {
    year,
    month,
    day,
    path: `/${year}/${pad2(month)}/${pad2(day)}`,
    from: ymd(year, month, day),
    to: ymd(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()),
    label: `${day} ${MONTH_NAMES[month - 1]} ${year}`,
  };
}

/**
 * Same-site `href`/`src` addresses in rendered HTML made absolute against the site address,
 * for feed readers (a relative address means nothing outside the site). Protocol-relative,
 * external, fragment and `mailto:` addresses are left exactly as they are.
 */
export function absolutizeHtmlUrls(html: string, siteUrl: string): string {
  const base = siteUrl.trim().replace(/\/+$/, '');
  if (!base) return html;
  return html.replace(/\b(href|src)=(["'])(\/(?!\/)[^"']*)\2/gi, (_m, attr: string, quote: string, path: string) => `${attr}=${quote}${base}${path}${quote}`);
}

/**
 * WordPress-shaped addresses other tools still link to, answered with one redirect to the
 * canonical address: `/?feed=rss2|rss|atom|json`, `/feed` and `/?s=<query>` (search).
 * Only the home page carries the query forms, so a post's own parameters are never hijacked.
 */
export function feedAliasTarget(pathname: string, search: string): string | null {
  if (pathname === '/feed' || pathname === '/feed/') return '/feed.xml';
  if (pathname !== '/') return null;
  const params = new URLSearchParams(search);
  const feed = params.get('feed');
  if (feed === 'rss2' || feed === 'rss') return '/feed.xml';
  if (feed === 'atom') return '/feed.atom';
  if (feed === 'json') return '/feed.json';
  const s = params.get('s');
  if (s !== null && s.trim()) return `/search?q=${encodeURIComponent(s.trim()).replace(/%20/g, '+')}`;
  return null;
}

/** `rel="prev"` / `rel="next"` for a paged search: the query stays, page 1 has no parameter. */
export function searchPageLinks(siteUrl: string, query: string, page: number, hasNextPage: boolean): { prev: string | null; next: string | null } {
  const base = siteUrl.trim().replace(/\/+$/, '');
  const current = Math.max(1, Math.floor(Number(page) || 1));
  const at = (n: number): string => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (n > 1) params.set('page', String(n));
    const qs = params.toString();
    return `${base}/search${qs ? `?${qs}` : ''}`;
  };
  return { prev: current > 1 ? at(current - 1) : null, next: hasNextPage ? at(current + 1) : null };
}

export interface ShareLink {
  id: 'x' | 'facebook' | 'whatsapp' | 'telegram' | 'linkedin' | 'email';
  label: string;
  href: string;
}

/**
 * Plain share addresses for a public page (no third-party script, nothing loaded until a
 * visitor clicks — the same click-to-load rule as embeds). Only an absolute http(s) page
 * address is shareable; anything else gives no links.
 */
export function shareLinks(url: string, title: string): ShareLink[] {
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return [];
  }
  if (page.protocol !== 'http:' && page.protocol !== 'https:') return [];
  const u = encodeURIComponent(page.href);
  const t = encodeURIComponent(title.trim());
  return [
    { id: 'x', label: 'X', href: `https://twitter.com/intent/tweet?url=${u}&text=${t}` },
    { id: 'facebook', label: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${u}` },
    { id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/?text=${encodeURIComponent(`${title.trim()} ${page.href}`)}` },
    { id: 'telegram', label: 'Telegram', href: `https://t.me/share/url?url=${u}&text=${t}` },
    { id: 'linkedin', label: 'LinkedIn', href: `https://www.linkedin.com/sharing/share-offsite/?url=${u}` },
    { id: 'email', label: 'Email', href: `mailto:?subject=${t}&body=${u}` },
  ];
}

/**
 * WordPress-shaped pretty pagination (`/page/2`, `/category/news/page/3`, `/author/bea/page/4`,
 * `/books/page/2`) as the one canonical address Mayo serves (`/?page=2`, `/category/news?page=3`).
 * Page 1 is the bare list address. Other query parameters ride along; an existing `page`
 * parameter is replaced. Null for anything else: junk or out-of-range numbers (the archive
 * itself caps at page 10,000), deeper paths, and core mounts (`/admin/page/2` is not a list).
 * Whether the list exists is the caller's check — this only reads the address shape.
 */
export function pagedPathRedirect(pathname: string, search = ''): string | null {
  if (typeof pathname !== 'string' || pathname.includes('\\') || pathname.includes('//')) return null;
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length < 2 || segments.length > 4) return null;
  if (segments[segments.length - 2] !== 'page') return null;
  const raw = segments[segments.length - 1]!;
  if (!/^\d{1,5}$/.test(raw)) return null;
  const page = Number(raw);
  if (page < 1 || page > 10_000) return null;
  const head = segments.slice(0, -2);
  // Core mounts are never public lists, and a list slug is one plain segment.
  if (head.some((s) => !/^[^\s<>"']+$/.test(s))) return null;
  if (head.length === 1 && ['admin', 'api', 'setup', 'uploads', 'wp-json', '_astro', 'theme-assets', 'plugin-assets', '__mayo', 'category', 'tag', 'author', 'search'].includes(head[0]!.toLowerCase())) return null;
  if (head.length === 2 && !['category', 'tag', 'author'].includes(head[0]!)) return null;
  const base = head.length === 0 ? '/' : `/${head.join('/')}`;
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  params.delete('page');
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

/**
 * Feed autodiscovery as an HTTP `Link` header value: the site's RSS, Atom and JSON feeds on
 * every public page (readers and browsers find them even when a theme prints no head links),
 * with the archive's own feed first on a category, tag or author archive. Addresses are
 * same-site paths; a slug is encoded so it can never break out of the header.
 */
export function feedLinkHeader(pathname: string): string {
  const links: Array<[string, string, string]> = [];
  const archive = /^\/(category|tag|author)\/([^/]+)\/?$/.exec(typeof pathname === 'string' ? pathname : '');
  if (archive) {
    let slug = archive[2]!;
    try {
      slug = decodeURIComponent(slug);
    } catch {
      // keep the raw segment; it is encoded below either way
    }
    links.push([`/${archive[1]}/${encodeURIComponent(slug)}/feed.xml`, 'application/rss+xml', 'Archive RSS feed']);
  }
  links.push(
    ['/feed.xml', 'application/rss+xml', 'RSS feed'],
    ['/feed.atom', 'application/atom+xml', 'Atom feed'],
    ['/feed.json', 'application/feed+json', 'JSON feed']
  );
  return links.map(([href, type, title]) => `<${href}>; rel="alternate"; type="${type}"; title="${title}"`).join(', ');
}

/**
 * Reading time in whole minutes at 200 words a minute, for a post byline. Markup is stripped
 * first; a word is a run of letters, marks and numbers, so Gujarati vowel signs stay part of
 * their word. Empty text is 0 (print nothing); any real text is at least 1.
 */
export function readingTimeMinutes(text: string | null | undefined): number {
  if (!text || typeof text !== 'string') return 0;
  const plain = stripTags(text);
  const words = plain.match(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)?/gu);
  if (!words || words.length === 0) return 0;
  return Math.max(1, Math.ceil(words.length / 200));
}

/** Posts on one feed page: the size feeds have always used, now also the paging step. */
export const FEED_PAGE_SIZE = 20;
/** Deepest feed page offered (`?page=`); past this a reader is scraping, not reading. */
export const FEED_MAX_PAGE = 1000;

/**
 * The `?page=` of a feed address: absent is page 1, a plain decimal in range is that page,
 * anything else (junk, 0, a fraction, a repeated parameter, past the cap) is null so the
 * route can answer 400 instead of quietly serving page 1 under a wrong address.
 */
export function parseFeedPage(value: unknown): number | null {
  if (value === undefined) return 1;
  if (typeof value !== 'string' || !/^[1-9]\d{0,6}$/.test(value)) return null;
  const page = Number(value);
  return page <= FEED_MAX_PAGE ? page : null;
}

/**
 * Self / previous / next addresses of one feed page. Page 1 is the bare feed address (the
 * one themes and head links advertise), so `prev` from page 2 drops the parameter.
 */
export function feedPageUrls(
  siteUrl: string,
  feedPath: string,
  page: number,
  hasNextPage: boolean
): { self: string; prev: string | null; next: string | null } {
  const base = `${siteUrl.replace(/\/+$/, '')}${feedPath}`;
  const at = (n: number): string => (n <= 1 ? base : `${base}?page=${n}`);
  return { self: at(page), prev: page > 1 ? at(page - 1) : null, next: hasNextPage ? at(page + 1) : null };
}

/**
 * The TDM Reservation Protocol document (`/.well-known/tdmrep.json`): whether the owner
 * reserves text-and-data-mining rights over the whole site. It follows the same switches
 * as robots.txt — indexing off, or AI crawlers turned away in Settings, reserves the
 * rights (1); both allowed states no reservation (0). A request well-behaved miners
 * honour, like robots.txt, not a lock.
 */
export function tdmRepDocument(indexingAllowed: boolean, aiCrawlersAllowed: boolean): Array<{ location: string; 'tdm-reservation': 0 | 1 }> {
  return [{ location: '/', 'tdm-reservation': indexingAllowed && aiCrawlersAllowed ? 0 : 1 }];
}

/**
 * Speculation Rules document (`/speculation-rules.json`, task 121/122): the browser may
 * *prefetch* same-site pages the visitor is likely to open next (moderate eagerness:
 * on hover / touch-down intent, not on sight), so navigation feels instant. Prefetch
 * only, never prerender — a prerendered page runs scripts and could count as a visit.
 * Never prefetched: admin/API/setup/uploads and other core mounts, sign-in/account,
 * search (rate-limited, personal), feeds/sitemap/robots and other documents, any
 * address with a query string (previews, tracking, actions), downloads, new-tab and
 * `rel="nofollow"` links. Page-view counting already ignores prefetch requests.
 */
export function speculationRules(): Record<string, unknown> {
  return {
    prefetch: [
      {
        source: 'document',
        eagerness: 'moderate',
        where: {
          and: [
            { href_matches: '/*' },
            {
              not: {
                href_matches: [
                  '/admin/*',
                  '/admin-assets/*',
                  '/api/*',
                  '/wp-json/*',
                  '/setup/*',
                  '/uploads/*',
                  '/_astro/*',
                  '/theme-assets/*',
                  '/plugin-assets/*',
                  '/__mayo/*',
                  '/search',
                  '/search/*',
                  '/login',
                  '/account',
                  '/account/*',
                  '/feed.xml',
                  '/feed.atom',
                  '/feed.json',
                  '/robots.txt',
                  '/sitemap.xml',
                  '/sitemap-*.xml',
                  '/opml.xml',
                  '/speculation-rules.json',
                  '/*.md',
                  '/*/*.md',
                  '/*\\?*',
                ],
              },
            },
            { not: { selector_matches: 'a[download], a[target="_blank"], a[rel~=nofollow]' } },
          ],
        },
      },
    ],
  };
}

/**
 * Writing direction of a page language (`ar`, `he`, `fa`, `ur` … read right to left), for
 * `<html dir>`. Anything that is not a valid language tag reads left to right, like the
 * default, so no bad attribute is printed.
 */
// Scripts written right to left (ISO 15924). An explicit script in the tag decides the
// direction on its own: `az-Arab` reads right to left, `az-Latn` left to right.
const RTL_SCRIPTS = new Set([
  'Adlm', 'Arab', 'Armi', 'Avst', 'Cprt', 'Hatr', 'Hebr', 'Hung', 'Lydi', 'Mand', 'Mani',
  'Mend', 'Merc', 'Mero', 'Narb', 'Nbat', 'Nkoo', 'Palm', 'Phlp', 'Phnx', 'Prti', 'Rohg',
  'Samr', 'Sarb', 'Sogd', 'Syrc', 'Thaa', 'Xpeo', 'Yezi',
]);
// Languages whose usual script is right to left, for tags with no script subtag. This is
// the fallback when the runtime's Intl data cannot answer: `textInfo` is missing on some
// Node/ICU builds (small-icu, older data), and a page in Arabic must still get dir="rtl".
const RTL_LANGUAGES = new Set([
  'acm', 'afb', 'aii', 'ajp', 'apc', 'apd', 'ar', 'arc', 'arq', 'ary', 'arz', 'avl', 'ayh',
  'azb', 'bbz', 'bgn', 'bqi', 'ckb', 'dv', 'fa', 'glk', 'he', 'hno', 'iw', 'ji', 'khw', 'ks',
  'lrc', 'mzn', 'nqo', 'ota', 'pga', 'prs', 'ps', 'rhg', 'sd', 'shu', 'skr', 'syr', 'ug',
  'ur', 'yi',
]);

export function textDirection(lang: string | null | undefined): 'ltr' | 'rtl' {
  if (!lang || !lang.trim()) return 'ltr';
  try {
    const locale = new Intl.Locale(lang.trim().replace(/_/g, '-')) as Intl.Locale & {
      textInfo?: { direction?: string };
      getTextInfo?: () => { direction?: string };
    };
    if (locale.script) return RTL_SCRIPTS.has(locale.script) ? 'rtl' : 'ltr';
    if (RTL_LANGUAGES.has(locale.language)) return 'rtl';
    let direction: string | undefined;
    try {
      direction = locale.getTextInfo?.().direction ?? locale.textInfo?.direction;
    } catch {
      direction = locale.textInfo?.direction;
    }
    return direction === 'rtl' ? 'rtl' : 'ltr';
  } catch {
    return 'ltr';
  }
}

export interface ApiCatalogLink {
  href: string;
  type: string;
}

export interface ApiCatalogDocument {
  linkset: Array<{
    anchor: string;
    'service-desc': ApiCatalogLink[];
    'service-doc': ApiCatalogLink[];
    status: ApiCatalogLink[];
  }>;
}

/**
 * The API catalog (`/.well-known/api-catalog`, RFC 9727): one linkset naming the REST API
 * and where its machine-readable description (OpenAPI), its human documentation and its
 * status live, so a tool can find them from the site address alone. A site address that
 * is not http(s) gives same-site paths instead of a made-up origin.
 */
export function apiCatalogDocument(siteUrl: string): ApiCatalogDocument {
  let base = '';
  try {
    const parsed = new URL(siteUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') base = parsed.origin;
  } catch {
    base = '';
  }
  return {
    linkset: [
      {
        anchor: `${base}/api/v1`,
        'service-desc': [{ href: `${base}/api/v1/openapi.json`, type: 'application/vnd.oai.openapi+json;version=3.1' }],
        'service-doc': [{ href: `${base}/api/docs`, type: 'text/html' }],
        status: [{ href: `${base}/healthz`, type: 'application/json' }],
      },
    ],
  };
}

/** The site's origin (`https://example.test`), or '' when the configured address is not http(s). */
function siteOrigin(siteUrl: string): string {
  try {
    const parsed = new URL(siteUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

/**
 * `/.well-known/passkey-endpoints` (W3C passkey endpoints): password managers and browsers
 * ask where this site lets a signed-in user add or manage a passkey. Both live on the
 * account page; the document itself carries no user data.
 */
export function passkeyEndpointsDocument(siteUrl: string): { enroll: string; manage: string } {
  const account = `${siteOrigin(siteUrl)}/admin/account`;
  return { enroll: account, manage: account };
}

/** `/.well-known/nodeinfo`: where the NodeInfo 2.1 document lives. */
export function nodeInfoDiscoveryDocument(siteUrl: string): { links: Array<{ rel: string; href: string }> } {
  return {
    links: [{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1', href: `${siteOrigin(siteUrl)}/nodeinfo/2.1` }],
  };
}

export interface NodeInfoInput {
  /** The running Mayo version, as reported to MCP clients. */
  version: string;
  openRegistrations: boolean;
  nodeName: string;
  nodeDescription: string;
  users: { total: number; activeHalfyear: number; activeMonth: number };
  localPosts: number;
  localComments: number;
}

/**
 * NodeInfo 2.1: what software this site runs and how big it is, for fediverse and
 * directory tools. Mayo speaks no federation protocol, so `protocols` and `services`
 * stay empty rather than claiming ActivityPub it does not have.
 */
export function nodeInfoDocument(input: NodeInfoInput): Record<string, unknown> & {
  version: string;
  software: { name: string; version: string };
  protocols: string[];
  services: { inbound: string[]; outbound: string[] };
  openRegistrations: boolean;
  usage: { users: { total: number; activeHalfyear: number; activeMonth: number }; localPosts: number; localComments: number };
  metadata: { nodeName: string; nodeDescription: string };
} {
  const count = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  return {
    version: '2.1',
    software: { name: 'mayocms', version: input.version },
    protocols: [],
    services: { inbound: [], outbound: [] },
    openRegistrations: input.openRegistrations === true,
    usage: {
      users: {
        total: count(input.users.total),
        activeHalfyear: count(input.users.activeHalfyear),
        activeMonth: count(input.users.activeMonth),
      },
      localPosts: count(input.localPosts),
      localComments: count(input.localComments),
    },
    metadata: { nodeName: input.nodeName, nodeDescription: input.nodeDescription },
  };
}

/**
 * The username a WebFinger `resource` asks about, or null: `acct:<user>@<this site's host>`
 * or this site's own author address. Anything for another host is not ours to answer.
 */
export function parseWebFingerResource(resource: unknown, siteUrl: string): string | null {
  if (typeof resource !== 'string' || !resource.trim() || resource.length > 500) return null;
  let host: string;
  try {
    host = new URL(siteUrl.trim()).host.toLowerCase();
  } catch {
    return null;
  }
  const value = resource.trim();
  const acct = /^acct:([^@\s/]+)@([^@\s/]+)$/i.exec(value);
  if (acct) return acct[2]!.toLowerCase() === host ? safeUsername(acct[1]!) : null;
  try {
    const parsed = new URL(value);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.host.toLowerCase() !== host) return null;
    const author = /^\/author\/([^/]+)\/?$/.exec(parsed.pathname);
    return author ? safeUsername(decodeURIComponent(author[1]!)) : null;
  } catch {
    return null;
  }
}

/** A username as stored: no spaces, slashes or markup, never empty. */
function safeUsername(value: string): string | null {
  const name = value.trim();
  return name && name.length <= 100 && !/[\s/\\<>"'@]/.test(name) ? name : null;
}

export interface WebFingerLink {
  rel: string;
  type?: string;
  href: string;
}

/**
 * WebFinger (RFC 7033) JRD for one public author: the profile page, the author feed and
 * the avatar when there is a safe one. Never the email address.
 */
export function webFingerDocument(input: { siteUrl: string; username: string; avatarUrl?: string | null }): {
  subject: string;
  aliases: string[];
  links: WebFingerLink[];
} {
  const origin = siteOrigin(input.siteUrl);
  const host = origin ? new URL(origin).host : '';
  const profile = `${origin}/author/${encodeURIComponent(input.username)}`;
  const links: WebFingerLink[] = [
    { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: profile },
    { rel: 'alternate', type: 'application/rss+xml', href: `${profile}/feed.xml` },
  ];
  const avatar = typeof input.avatarUrl === 'string' ? input.avatarUrl.trim() : '';
  if (avatar) {
    try {
      const resolved = new URL(avatar, origin ? `${origin}/` : undefined);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        links.push({ rel: 'http://webfinger.net/rel/avatar', href: resolved.href });
      }
    } catch {
      // No safe avatar address: no avatar link.
    }
  }
  return { subject: `acct:${input.username}@${host}`, aliases: [profile], links };
}

/**
 * Plain text for a `<meta content="…">` value: whitespace collapsed, control
 * characters dropped, capped (200 by default). Null when nothing is left, so
 * no empty meta tag is printed.
 */
export function cleanMetaText(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Math.max(1, max))
    .trim();
  return text || null;
}

/**
 * Open Graph article fields from a post's terms: the first category is
 * `article:section`, tags become one `article:tag` each (cleaned,
 * de-duplicated ignoring case, at most 10).
 */
export function articleMeta(
  categories: Array<string | null | undefined> | null | undefined,
  tags: Array<string | null | undefined> | null | undefined
): { section: string | null; tags: string[] } {
  const section = (categories ?? []).map((c) => cleanMetaText(c, 100)).find((c) => c !== null) ?? null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags ?? []) {
    const clean = cleanMetaText(tag, 100);
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= 10) break;
  }
  return { section, tags: out };
}

const escapeXmlText = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Host-meta (RFC 6415) as JRD: how a client that only knows this site's
 * address finds its WebFinger endpoint (`lrdd` template). A site address
 * that is not http(s) never invents an origin: the template stays a
 * same-site path and there is no subject.
 */
export function hostMetaDocument(siteUrl: string): {
  subject?: string;
  links: Array<{ rel: string; template: string; type: string }>;
} {
  let origin: string | null = null;
  try {
    const parsed = new URL(siteUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origin = parsed.origin;
  } catch {
    origin = null;
  }
  return {
    ...(origin ? { subject: origin } : {}),
    links: [
      {
        rel: 'lrdd',
        template: `${origin ?? ''}/.well-known/webfinger?resource={uri}`,
        type: 'application/jrd+json',
      },
    ],
  };
}

/** Host-meta as XRD (`/.well-known/host-meta`), the same link as the JRD form. */
export function hostMetaXrd(siteUrl: string): string {
  const doc = hostMetaDocument(siteUrl);
  const link = doc.links[0]!;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<XRD xmlns="http://docs.oasis-open.org/ns/xri/xrd-1.0">` +
    (doc.subject ? `<Subject>${escapeXmlText(doc.subject)}</Subject>` : '') +
    `<Link rel="lrdd" template="${escapeXmlText(link.template)}" type="application/jrd+json"/>` +
    `</XRD>`
  );
}

/** A checked `#rrggbb` colour (a `#rgb` shorthand is expanded), or null for anything else. */
export function checkedHexColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`;
  return null;
}

/**
 * App / pinned-site head fields from the site settings: the name a phone or
 * Windows shows for a saved site (cleaned, capped like the site title setting)
 * and the tile colour (only a checked hex colour is ever printed).
 */
export function appHeadMeta(
  siteTitle: unknown,
  primaryColor: unknown
): { appName: string | null; tileColor: string | null } {
  const cleaned =
    typeof siteTitle === 'string'
      ? siteTitle
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 100)
          .trim()
      : '';
  return { appName: cleaned || null, tileColor: checkedHexColor(primaryColor) };
}

const escapeXmlAttr = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Windows pinned-site tile config (`/browserconfig.xml`): the site icon at the
 * four tile sizes plus the site colour. The icon is the configured favicon or
 * logo made absolute from SITE_URL; with none (or a junk address) the default
 * `/favicon.svg` is named, and a junk SITE_URL never invents an origin.
 */
export function browserConfigXml(siteUrl: string, iconUrl: string | null | undefined, primaryColor: unknown): string {
  let origin: string | null = null;
  try {
    const parsed = new URL(siteUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origin = parsed.origin;
  } catch {
    origin = null;
  }
  let icon = origin ? `${origin}/favicon.svg` : '/favicon.svg';
  const raw = typeof iconUrl === 'string' ? iconUrl.trim() : '';
  if (raw) {
    try {
      const resolved = new URL(raw, origin ? `${origin}/` : 'http://mayo.invalid/');
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        icon = origin || resolved.hostname !== 'mayo.invalid' ? resolved.href : `${resolved.pathname}${resolved.search}`;
      }
    } catch {
      // Keep the default icon.
    }
  }
  const src = escapeXmlAttr(icon);
  const tileColor = checkedHexColor(primaryColor);
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<browserconfig><msapplication><tile>` +
    `<square70x70logo src="${src}"/><square150x150logo src="${src}"/>` +
    `<wide310x150logo src="${src}"/><square310x310logo src="${src}"/>` +
    (tileColor ? `<TileColor>${tileColor}</TileColor>` : '') +
    `</tile></msapplication></browserconfig>`
  );
}

const OG_IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

/** `og:image:type` from the shared image's file extension, or null when it has none we know. */
export function ogImageType(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  const path = url.trim().split(/[?#]/)[0] ?? '';
  const match = /\.([a-z0-9]+)$/i.exec(path);
  return match ? (OG_IMAGE_TYPES[match[1]!.toLowerCase()] ?? null) : null;
}

/** `og:image:secure_url`: the image address itself, only when it is already https. */
export function ogImageSecureUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Campaign and click identifiers a shared link may carry. None of them changes what a
 * public page says, so a cache may ignore them (and their order) when matching a stored
 * answer (`No-Vary-Search`). Meaningful parameters (`page`, `q`, `sort`, `ref`, …) are
 * never listed: ignoring one of those would serve the wrong page.
 */
export const TRACKING_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
  'ttclid',
  'li_fat_id',
  'yclid',
  'mc_cid',
  'mc_eid',
  'igshid',
  '_ga',
  '_gl',
  'mtm_campaign',
  'mtm_source',
  'mtm_medium',
  'pk_campaign',
  'hsa_cam',
  'hsa_grp',
  'hsa_ad',
  'hsa_src',
  'hsa_net',
  'hsa_ver',
] as const;

/** `No-Vary-Search` value: Structured Fields, list items space-separated and quoted. */
export const NO_VARY_SEARCH = `key-order, params=(${TRACKING_PARAMS.map((name) => `"${name}"`).join(' ')})`;

/**
 * Discovery `Link` header for public pages: the WordPress-compatible REST API (the
 * relation WordPress clients look for) and the OpenAPI description of Mayo's own API.
 */
export function publicDiscoveryLinkHeader(): string {
  return '</wp-json/>; rel="https://api.w.org/", </api/openapi.json>; rel="service-desc"; type="application/json"';
}

/** One `<meta name="DC.…">` entry; content is cleaned and capped, empties are dropped. */
export function dublinCoreMeta(page: {
  title: string;
  description?: string;
  authorName?: string;
  publishedAt?: string | null;
  language?: string | null;
  url: string;
  siteTitle: string;
  type: 'website' | 'article';
}): Array<{ name: string; content: string }> {
  const clean = (value: string | null | undefined, cap = 300): string =>
    (value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, cap);
  let identifier = '';
  try {
    const parsed = new URL(page.url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') identifier = parsed.href;
  } catch {
    identifier = '';
  }
  const entries: Array<[string, string]> = [
    ['DC.title', clean(page.title)],
    ['DC.description', clean(page.description, 500)],
    ['DC.creator', clean(page.authorName, 100)],
    ['DC.date', page.type === 'article' ? clean(page.publishedAt, 40) : ''],
    ['DC.language', clean(page.language, 35)],
    ['DC.identifier', identifier],
    ['DC.publisher', clean(page.siteTitle, 100)],
    ['DC.type', page.type === 'article' ? 'Text' : ''],
  ];
  // A page with no title and no address has nothing worth cataloguing.
  if (!entries[0]![1] && !identifier) return [];
  return entries.filter(([, content]) => content).map(([name, content]) => ({ name, content }));
}

/**
 * The origin to `preconnect` to for a shared/hero picture kept on another host
 * (cloud storage, a CDN), or null when the picture is same-site or not http(s).
 */
export function externalImageOrigin(image: string | null | undefined, pageUrl: string): string | null {
  if (!image || !image.trim()) return null;
  try {
    const picture = new URL(image.trim());
    const page = new URL(pageUrl);
    if (picture.protocol !== 'http:' && picture.protocol !== 'https:') return null;
    return picture.origin === page.origin ? null : picture.origin;
  } catch {
    return null;
  }
}

/**
 * Where `/apple-touch-icon.png` sends a browser: the configured favicon, else the logo,
 * else the default icon. Only a same-site path or an http(s) address is ever used, so a
 * junk setting can never turn the redirect into an open one.
 */
export function safeIconRedirect(faviconUrl: string | null | undefined, logoUrl: string | null | undefined): string {
  for (const candidate of [faviconUrl, logoUrl]) {
    const value = (candidate ?? '').trim();
    if (!value || /[\s\\<>"']/.test(value)) continue;
    if (/^\/(?!\/)/.test(value)) return value;
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
    } catch {
      // not an address at all: try the next candidate
    }
  }
  return '/favicon.svg';
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * The offline fallback page a service worker shows when a navigation cannot reach the
 * site. Plain HTML with no script, so it works from the device cache exactly as served.
 */
export function offlinePageHtml(siteTitle: string, tagline = ''): string {
  const title = escapeHtml(siteTitle.trim() || 'mayo');
  const line = tagline.trim() ? `<p>${escapeHtml(tagline.trim())}</p>` : '';
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex">' +
    `<title>Offline | ${title}</title>` +
    '<style>body{font-family:system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100dvh;padding:1.5rem;text-align:center}main{max-width:26rem}a{color:inherit}</style>' +
    `</head><body><main><h1>You are offline</h1><p>${title} could not be reached. Check your connection, then try again.</p>${line}` +
    '<p><a href="/">Back to the home page</a></p></main></body></html>'
  );
}

/**
 * The service worker (`/mayo-service-worker.js`). Deliberately narrow: navigations are
 * network-first and fall back to the offline page, and only hashed theme assets are
 * kept on the device (stale-while-revalidate). No HTML page, API answer, upload or
 * admin screen is ever stored, so members-only, password and personalised pages cannot
 * leak from a shared device cache or go stale behind a visitor's back.
 */
export function serviceWorkerScript(): string {
  return [
    "'use strict';",
    "const CACHE = 'mayo-offline-v1';",
    "const OFFLINE = '/offline';",
    "const STATIC_PREFIXES = ['/_astro/', '/theme-assets/'];",
    "self.addEventListener('install', (event) => {",
    '  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(OFFLINE)).then(() => self.skipWaiting()));',
    '});',
    "self.addEventListener('activate', (event) => {",
    '  event.waitUntil(',
    '    caches.keys()',
    "      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('mayo-') && key !== CACHE).map((key) => caches.delete(key))))",
    '      .then(() => self.clients.claim())',
    '  );',
    '});',
    "self.addEventListener('fetch', (event) => {",
    '  const request = event.request;',
    "  if (request.method !== 'GET') return;",
    '  const url = new URL(request.url);',
    '  if (url.origin !== self.location.origin) return;',
    "  if (request.mode === 'navigate') {",
    '    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE)));',
    '    return;',
    '  }',
    "  const isStatic = STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix)) || url.pathname === '/favicon.svg';",
    '  if (!isStatic) return;',
    '  event.respondWith(',
    '    caches.match(request).then((cached) => {',
    '      const network = fetch(request)',
    '        .then((response) => {',
    "          if (response.ok && response.type === 'basic') {",
    '            const copy = response.clone();',
    '            caches.open(CACHE).then((cache) => cache.put(request, copy));',
    '          }',
    '          return response;',
    '        })',
    '        .catch(() => cached);',
    '      return cached || network;',
    '    })',
    '  );',
    '});',
    '',
  ].join('\n');
}

/** The tiny registration script themes ship; a no-op where service workers cannot run. */
export function serviceWorkerRegisterScript(): string {
  return [
    "if ('serviceWorker' in navigator && window.isSecureContext) {",
    "  window.addEventListener('load', () => {",
    "    navigator.serviceWorker.register('/mayo-service-worker.js', { scope: '/' }).catch(() => {});",
    '  });',
    '}',
    '',
  ].join('\n');
}

/** A calendar period a date archive (and its feed) covers, as a half-open text range. */
export interface DateFeedPeriod {
  /** First day of the period, `YYYY-MM-DD` (inclusive). */
  start: string;
  /** First day after the period, `YYYY-MM-DD` (exclusive). */
  end: string;
  label: string;
  path: string;
}

/**
 * The period `/2026`, `/2026/12` or `/2026/12/31` covers, or null for an impossible
 * or junk period (`2026/13`, `2026/02/30`). Dates compare as text on every
 * database, so the range works the same on SQLite, MySQL and PostgreSQL.
 */
export function dateFeedPeriod(year: string, month?: string, day?: string): DateFeedPeriod | null {
  if (!/^\d{4}$/.test(year) || year === '0000') return null;
  if (month !== undefined && !/^(0[1-9]|1[0-2])$/.test(month)) return null;
  if (day !== undefined && month === undefined) return null;
  const y = Number(year);
  const m = month === undefined ? 1 : Number(month);
  const d = day === undefined ? 1 : Number(day);
  const start = new Date(Date.UTC(y, m - 1, d));
  if (start.getUTCFullYear() !== y || start.getUTCMonth() !== m - 1 || start.getUTCDate() !== d) return null;
  const end =
    day !== undefined
      ? new Date(Date.UTC(y, m - 1, d + 1))
      : month !== undefined
        ? new Date(Date.UTC(y, m, 1))
        : new Date(Date.UTC(y + 1, 0, 1));
  // Built by hand so the year after 9999 still compares as text after every post date.
  const iso = (date: Date) =>
    `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  const label = day !== undefined ? `${year}-${month}-${day}` : month !== undefined ? `${year}-${month}` : year;
  return { start: iso(start), end: iso(end), label, path: `/${label.replace(/-/g, '/')}` };
}

/** A search-feed query cleaned up, or null when empty or over-long (never a feed of everything). */
export function feedSearchQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const query = raw.replace(/\s+/g, ' ').trim();
  return query && query.length <= 200 ? query : null;
}

/**
 * The feed addresses an archive page should advertise (feed autodiscovery), or null
 * when the page is not a category, tag, author, date or search archive. A language
 * prefix (`/gu/category/news`) still names the one unprefixed archive feed, exactly
 * as the archive feeds themselves are served. The slug segment is kept as written
 * (already percent-encoded); a decoded `..` segment is refused.
 */
export function archiveFeedLinks(pathname: string, search = ''): { rss: string; atom: string; json: string } | null {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const links = (base: string, query = '') => ({
    rss: `${base}/feed.xml${query}`,
    atom: `${base}/feed.atom${query}`,
    json: `${base}/feed.json${query}`,
  });
  const match = (path: string): { rss: string; atom: string; json: string } | null => {
    const term = /^\/(category|tag|author)\/([^/]+)$/.exec(path);
    if (term) {
      let slug = term[2]!;
      try {
        slug = decodeURIComponent(slug);
      } catch {
        return null;
      }
      if (!slug || slug === '.' || slug === '..' || /[\s\\<>"']/.test(slug)) return null;
      return links(`/${term[1]}/${term[2]}`);
    }
    const date = /^\/(\d{4})(?:\/(\d{2})(?:\/(\d{2}))?)?$/.exec(path);
    if (date) {
      const period = dateFeedPeriod(date[1]!, date[2], date[3]);
      return period ? links(period.path) : null;
    }
    if (path === '/search') {
      const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
      const query = feedSearchQuery(params.get('q') ?? params.get('s'));
      return query ? links('/search', `?q=${encodeURIComponent(query)}`) : null;
    }
    return null;
  };
  const direct = match(clean);
  if (direct) return direct;
  // One language prefix segment (`/gu/…`, `/pt-BR/…`) in front of the archive.
  const prefixed = /^\/[a-z]{2,3}(?:-[a-z0-9]{2,8})?(\/.+)$/i.exec(clean);
  return prefixed ? match(prefixed[1]!) : null;
}

export type LegacyWordPressAnswer =
  | { status: 301 | 302; location: string }
  | { status: 405 | 410; message: string };

const LEGACY_REDIRECTS: Record<string, { status: 301 | 302; location: string }> = {
  '/wp-rss.php': { status: 301, location: '/feed.xml' },
  '/wp-rss2.php': { status: 301, location: '/feed.xml' },
  '/wp-feed.php': { status: 301, location: '/feed.xml' },
  // RSS 1.0/RDF readers read the RSS 2.0 feed; there is no separate RDF document.
  '/wp-rdf.php': { status: 301, location: '/feed.xml' },
  '/wp-atom.php': { status: 301, location: '/feed.atom' },
  '/wp-links-opml.php': { status: 301, location: '/opml.xml' },
  '/wp-signup.php': { status: 302, location: '/register' },
  '/wp-activate.php': { status: 302, location: '/login' },
};

const LEGACY_GONE: Record<string, LegacyWordPressAnswer> = {
  '/wp-cron.php': { status: 410, message: 'Scheduled tasks run inside Mayo; there is no cron address to call.' },
  '/wp-trackback.php': { status: 410, message: 'Trackbacks are not accepted here.' },
  '/wp-mail.php': { status: 410, message: 'Posts by email are not accepted here.' },
  '/wp-comments-post.php': { status: 405, message: 'Comments are posted from the post page, not this address.' },
};

/**
 * What a guessed legacy WordPress address answers on a migrated site: the old feed,
 * signup, activation and blogroll addresses redirect to Mayo's own, migrated media
 * under `/wp-content/uploads/…` moves to `/uploads/…`, and endpoints Mayo does not
 * run (cron, trackback, post-by-email, comment posting) say so plainly instead of
 * falling through to a themed 404. `/index.php` keeps its query (`?p=42` and friends
 * are then read by the home page's own aliases). Null: not a legacy address.
 * A posted body is never read by any of these.
 */
export function legacyWordPressTarget(pathname: string, search = ''): LegacyWordPressAnswer | null {
  const path = pathname.toLowerCase();
  if (path === '/index.php') {
    const query = search && search !== '?' ? (search.startsWith('?') ? search : `?${search}`) : '';
    return { status: 301, location: `/${query}` };
  }
  const redirect = LEGACY_REDIRECTS[path];
  if (redirect) return redirect;
  const gone = LEGACY_GONE[path];
  if (gone) return gone;
  const uploads = /^\/wp-content\/uploads\/(.+)$/i.exec(pathname);
  if (uploads) {
    const rest = uploads[1]!;
    const segments = rest.split('/');
    const safe = segments.every((segment) => {
      if (!segment || segment.includes('\\')) return false;
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        return false;
      }
      return decoded !== '.' && decoded !== '..' && !decoded.includes('/') && !decoded.includes('\\') && !/[\u0000-\u001f\u007f]/.test(decoded);
    });
    return safe ? { status: 301, location: `/uploads/${rest}` } : null;
  }
  return null;
}

export interface AuthorCard {
  name: string;
  username: string;
  siteTitle: string;
  /** Absolute site address. */
  siteUrl: string;
  /** Same-site path or absolute http(s) picture address; junk is dropped. */
  avatarUrl?: string | null;
  updatedAt?: string | null;
}

const vcardText = (value: string): string =>
  value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');

/** One vCard line folded to at most 75 octets, never splitting a character (RFC 6350 §3.2). */
function foldVCardLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let budget = 75;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (size > budget) {
      parts.push(current);
      current = ' ';
      budget = 74;
    }
    current += char;
    budget -= size;
  }
  parts.push(current);
  return parts.join('\r\n');
}

/**
 * An author's public contact card (vCard 4.0, `/author/<username>.vcf`): name,
 * username, site, archive and feed addresses, and the public picture when there is
 * a safe one. Never an email address — the archive page is the way to reach them.
 */
export function authorVCard(card: AuthorCard): string {
  const base = card.siteUrl.trim().replace(/\/+$/, '');
  const archive = `${base}/author/${encodeURIComponent(card.username)}`;
  let photo: string | null = null;
  if (card.avatarUrl && card.avatarUrl.trim()) {
    try {
      const resolved = new URL(card.avatarUrl.trim(), `${base}/`);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') photo = resolved.href;
    } catch {
      photo = null;
    }
  }
  const revised = card.updatedAt ? new Date(card.updatedAt) : null;
  const lines = [
    'BEGIN:VCARD',
    'VERSION:4.0',
    `FN:${vcardText(card.name || card.username)}`,
    `NICKNAME:${vcardText(card.username)}`,
    ...(card.siteTitle.trim() ? [`ORG:${vcardText(card.siteTitle)}`] : []),
    `URL:${archive}`,
    `URL:${archive}/feed.xml`,
    `SOURCE:${archive}`,
    ...(photo ? [`PHOTO:${photo}`] : []),
    ...(revised && !Number.isNaN(revised.getTime()) ? [`REV:${revised.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`] : []),
    'END:VCARD',
  ];
  return `${lines.map(foldVCardLine).join('\r\n')}\r\n`;
}

/**
 * Legacy editor-discovery documents (`/rsd.xml`, the Windows Live Writer
 * manifest): Mayo runs no XML-RPC or desktop-editor endpoint for them to
 * describe, so the route answers 410 plainly instead of a document that
 * would claim one. Exact paths only, case-insensitive like other reserved
 * core addresses.
 */
export function isLegacyEditorDiscoveryPath(path: string): boolean {
  const p = path.toLowerCase();
  return p === '/rsd.xml' || p === '/wlwmanifest.xml' || p === '/wp-includes/wlwmanifest.xml';
}

/** An author name fit for `<meta name="author">`: controls/whitespace collapsed, capped; null when empty. */
export function cleanAuthorMeta(name: string | null | undefined): string | null {
  if (!name) return null;
  const cleaned = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).trim();
  return cleaned || null;
}

export interface FeedAuthor {
  name: string;
  /** The author's archive address. Never an email. */
  url: string;
}

/**
 * The distinct authors of a feed's listed posts, for the feed-level author
 * list (JSON Feed `authors`, an author feed's Atom `<author>`): first name
 * wins per archive address, junk names/addresses dropped.
 */
export function uniqueFeedAuthors(authors: FeedAuthor[]): FeedAuthor[] {
  const seen = new Set<string>();
  const out: FeedAuthor[] = [];
  for (const author of authors) {
    const name = cleanAuthorMeta(author?.name);
    let url: string | null = null;
    try {
      const parsed = new URL(author?.url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed.href;
    } catch {
      url = null;
    }
    if (!name || !url || seen.has(url)) continue;
    seen.add(url);
    out.push({ name, url });
  }
  return out;
}

export function parseBlockedAiCrawlers(value: unknown): string[] {
  const names = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(',') : [];
  const wanted = new Set(names.map((n) => n.trim()).filter(Boolean));
  return AI_CRAWLERS.filter((bot) => wanted.has(bot));
}

