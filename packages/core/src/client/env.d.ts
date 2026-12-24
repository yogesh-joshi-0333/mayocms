/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** Language of the page being rendered (from the /:locale/ prefix or the default locale). */
    mayoLang?: string;
    /** Published translations of the current post, for <link rel="alternate" hreflang>. */
    mayoAlternates?: Array<{ locale: string; href: string }>;
    /** Breadcrumb trail of the current post (Home › category › post), printed as a BreadcrumbList. */
    mayoBreadcrumbs?: Array<{ name: string; url: string }>;
    /** Previous / next page of a paged list, for <link rel="prev"> / <link rel="next">. */
    mayoPrev?: string;
    mayoNext?: string;
  }
}
