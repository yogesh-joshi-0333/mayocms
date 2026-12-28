/**
 * @module services/installer/site-kinds.ts
 * @description "What are you building?" in setup: for each kind of site (blog, business, shop,
 * portfolio, course) a suggested theme, plugins and starter pages. Nothing is installed by this
 * module: it only lists suggestions, and the owner approves each one. A suggestion whose theme or
 * plugin is not available on this site is left out, so every choice ends with a complete-looking site.
 */

import { schemaFor, type MayoDB } from '../../db/client.js';
import { eq } from 'drizzle-orm';
import { execAll, execRun } from '../../db/async-adapter.js';

export const SITE_KINDS = ['blog', 'business', 'shop', 'portfolio', 'course'] as const;
export type SiteKind = (typeof SITE_KINDS)[number];

export interface SiteKindPage {
  slug: string;
  title: string;
}

export interface SiteKindPlan {
  kind: SiteKind;
  label: string;
  theme: string;
  plugins: string[];
  pages: SiteKindPage[];
}

const PLANS: Record<SiteKind, Omit<SiteKindPlan, 'kind'>> = {
  blog: {
    label: 'A blog',
    theme: 'margin',
    plugins: ['mayo-seo', 'mayo-related-posts', 'mayo-social-share', 'mayo-newsletter'],
    pages: [
      { slug: 'about', title: 'About' },
      { slug: 'contact', title: 'Contact' },
    ],
  },
  business: {
    label: 'A business or service',
    theme: 'signal',
    plugins: ['mayo-seo', 'mayo-faq', 'mayo-spam-guard', 'mayo-cookie-consent'],
    pages: [
      { slug: 'about', title: 'About us' },
      { slug: 'services', title: 'Services' },
      { slug: 'contact', title: 'Contact' },
    ],
  },
  shop: {
    label: 'A shop',
    theme: 'counter',
    plugins: ['mayo-seo', 'mayo-spam-guard', 'mayo-cookie-consent'],
    pages: [
      { slug: 'about', title: 'About' },
      { slug: 'shipping-and-returns', title: 'Shipping and returns' },
      { slug: 'contact', title: 'Contact' },
    ],
  },
  portfolio: {
    label: 'A portfolio',
    theme: 'folio',
    plugins: ['mayo-gallery', 'mayo-seo'],
    pages: [
      { slug: 'about', title: 'About' },
      { slug: 'work', title: 'Work' },
      { slug: 'contact', title: 'Contact' },
    ],
  },
  course: {
    label: 'A course or school',
    theme: 'syllabus',
    plugins: ['mayo-faq', 'mayo-newsletter', 'mayo-seo'],
    pages: [
      { slug: 'about', title: 'About' },
      { slug: 'courses', title: 'Courses' },
      { slug: 'contact', title: 'Contact' },
    ],
  },
};

export function isSiteKind(value: unknown): value is SiteKind {
  return typeof value === 'string' && (SITE_KINDS as readonly string[]).includes(value);
}

export interface Availability {
  themes: ReadonlySet<string>;
  plugins: ReadonlySet<string>;
}

/** The plan for one kind. Leaves out a plugin that is not available; a theme that is not available gives `theme: ''`. */
export function planForSiteKind(kind: SiteKind, available?: Availability): SiteKindPlan {
  const base = PLANS[kind];
  return {
    kind,
    label: base.label,
    theme: !available || available.themes.has(base.theme) ? base.theme : '',
    plugins: base.plugins.filter((p) => !available || available.plugins.has(p)),
    pages: base.pages.map((p) => ({ ...p })),
  };
}

export function allSiteKindPlans(available?: Availability): SiteKindPlan[] {
  return SITE_KINDS.map((k) => planForSiteKind(k, available));
}

/** Keeps the owner's choice as a private setting (never in the public settings API). Installs nothing. */
export async function saveSiteKind(db: MayoDB, kind: SiteKind): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const updatedAt = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key: 'site_kind', value: kind, isPublic: false, updatedAt })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: kind, isPublic: false, updatedAt } })
  );
}

export interface SiteKindSuggestion {
  type: 'theme' | 'plugin' | 'page';
  id: string;
  label: string;
  /** True when the site already has it, so the owner has nothing to approve. */
  done: boolean;
}

export interface SiteKindFacts {
  activeTheme: string | null;
  activePlugins: ReadonlySet<string>;
  pageSlugs: ReadonlySet<string>;
}

/** The list the owner approves after sign-in: one line per suggestion, each marked done when the site has it. */
export function suggestionsForPlan(plan: SiteKindPlan, facts: SiteKindFacts): SiteKindSuggestion[] {
  const out: SiteKindSuggestion[] = [];
  if (plan.theme) out.push({ type: 'theme', id: plan.theme, label: `Theme: ${plan.theme}`, done: facts.activeTheme === plan.theme });
  for (const p of plan.plugins) out.push({ type: 'plugin', id: p, label: `Plugin: ${p}`, done: facts.activePlugins.has(p) });
  for (const pg of plan.pages) out.push({ type: 'page', id: pg.slug, label: `Page: ${pg.title}`, done: facts.pageSlugs.has(pg.slug) });
  return out;
}

/** Starter pages that are really there for visitors: a draft or trashed page does not finish the site. */
export function publishedPageSlugs(pages: Iterable<{ slug: string; status: string }>): Set<string> {
  return new Set([...pages].filter((p) => p.status === 'published').map((p) => p.slug));
}

/** The owner's saved kind, or null when none was chosen at setup. */
export async function loadSavedSiteKind(db: MayoDB): Promise<SiteKind | null> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_kind')));
  const v = rows[0]?.value;
  return isSiteKind(v) ? v : null;
}
