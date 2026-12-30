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
    /** Picture for shared links of a plugin page, from getRouteSeo(). */
    mayoImage?: string;
    /** Product JSON-LD core built from a plugin page's plain fields, from getRouteSeo(). */
    mayoProductJsonLd?: Record<string, unknown>;
  }
}
