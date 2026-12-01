/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** Language of the page being rendered (from the /:locale/ prefix or the default locale). */
    mayoLang?: string;
    /** Published translations of the current post, for <link rel="alternate" hreflang>. */
    mayoAlternates?: Array<{ locale: string; href: string }>;
  }
}
