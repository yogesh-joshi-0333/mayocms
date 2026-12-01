/**
 * @module services/content/seo-meta.ts
 * @description SEO head tags shared by the built-in theme and mayocms/theme components.
 */

export interface SeoHeadInput {
  title: string;
  description?: string;
  siteTitle: string;
  url: string;
  type?: 'website' | 'article';
  publishedAt?: string | null;
  authorName?: string;
  /** Translations of this page: one <link rel="alternate" hreflang> each. */
  alternates?: Array<{ locale: string; href: string }>;
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The same tags `themes/default/components/SEO.astro` renders. */
export function buildSeoHeadHtml(input: SeoHeadInput): string {
  const description = input.description ?? '';
  const type = input.type ?? 'website';
  const fullTitle = input.title === input.siteTitle ? input.siteTitle : `${input.title} | ${input.siteTitle}`;
  const jsonLd =
    type === 'article'
      ? {
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: input.title,
          description,
          datePublished: input.publishedAt ?? undefined,
          author: input.authorName ? { '@type': 'Person', name: input.authorName } : undefined,
          publisher: { '@type': 'Organization', name: input.siteTitle },
        }
      : {
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: input.siteTitle,
          description,
          url: input.url,
        };

  const lines = [
    `<title>${esc(fullTitle)}</title>`,
    ...(input.alternates ?? []).map((a) => `<link rel="alternate" hreflang="${esc(a.locale)}" href="${esc(a.href)}" />`),
    description ? `<meta name="description" content="${esc(description)}" />` : '',
    `<meta property="og:type" content="${esc(type)}" />`,
    `<meta property="og:title" content="${esc(fullTitle)}" />`,
    description ? `<meta property="og:description" content="${esc(description)}" />` : '',
    `<meta property="og:url" content="${esc(input.url)}" />`,
    `<meta property="og:site_name" content="${esc(input.siteTitle)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(fullTitle)}" />`,
    description ? `<meta name="twitter:description" content="${esc(description)}" />` : '',
    `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`,
  ];
  return lines.filter(Boolean).join('\n');
}
