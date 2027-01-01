/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** Language of the page being rendered (from the /:locale/ prefix or the default locale). */
    mayoLang?: string;
    /** Published translations of the current post, for <link rel="alternate" hreflang>. */
    /** The locked post (members-only or password) the lock box belongs to; never its body. */
    mayoLock?: { id: string; postType: string; visibility?: string };
    mayoAlternates?: Array<{ locale: string; href: string }>;
    /** Breadcrumb trail of the current post (Home › category › post), printed as a BreadcrumbList. */
    mayoBreadcrumbs?: Array<{ name: string; url: string }>;
    /** Previous / next page of a paged list, for <link rel="prev"> / <link rel="next">. */
    mayoPrev?: string;
    mayoNext?: string;
    /** Canonical address a plugin page asked for (checked, same-site), from getRouteSeo(). */
    mayoCanonical?: string;
    /** Head title override (a term archive's SEO title, task 116), from getRouteSeo(). */
    mayoTitle?: string;
    /** Per-post robots value (task 116), from getRouteSeo(). */
    mayoRobots?: string;
    /** Picture for shared links of a plugin page, from getRouteSeo(). */
    mayoImage?: string;
    /** Size and alt text of the featured image, for og:image:width/height/alt. */
    mayoImageWidth?: number;
    mayoImageHeight?: number;
    mayoImageAlt?: string;
    /** Product JSON-LD core built from a plugin page's plain fields, from getRouteSeo(). */
    mayoProductJsonLd?: Record<string, unknown>;
    /** Tag names of the current post, for article keywords (from getRouteSeo()). */
    mayoKeywords?: string[];
    /** First category of the current post, for articleSection (from getRouteSeo()). */
    mayoSection?: string;
    /** Words in the current post body (from getRouteSeo()). */
    mayoWordCount?: number;
    /** Robots directive from getRouteSeo(): previews and empty archives are noindex. */
    mayoRobots?: string;
    /** This archive's own feed addresses from getRouteSeo(). */
    mayoFeed?: { rss: string; atom: string; json: string };
    /** Robots directive for this page (search/missing/private pages), from getRouteSeo() or the page itself. */
    mayoRobots?: string;
    /** Similar public pages for a 404/410 template, from getMissingPageSuggestions(). */
    mayoSuggestions?: Array<{ title: string; path: string; postTypeSlug: string }>;
    /** CollectionPage/ProfilePage JSON-LD for archives, from getRouteSeo(). */
    mayoPageJsonLd?: Record<string, unknown>;
    /** Body-derived meta description when none was written, from getRouteSeo(). */
    mayoDescription?: string;
    /** Meta robots for an indexable public page, from getRouteSeo(). */
    mayoRobots?: string;
    /** Shortlink of a public post or page, from getRouteSeo(). */
    mayoShortlink?: string;
    /** Comments feed address of a public post or page, from getRouteSeo(). */
    mayoCommentsFeed?: string;
    /** Author archive username, for og:type=profile. */
    mayoProfileUsername?: string;
    /** First category of a public post, printed as `article:section`, from getRouteSeo(). */
    mayoArticleSection?: string;
    /** Tags of a public post, printed as `article:tag`, from getRouteSeo(). */
    mayoArticleTags?: string[];
    /** Alt text of the shared picture, printed as `og:image:alt`, from getRouteSeo(). */
    mayoImageAlt?: string;
  }
}
