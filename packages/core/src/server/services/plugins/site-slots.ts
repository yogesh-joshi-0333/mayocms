/**
 * @module services/plugins/site-slots.ts
 * @description Public-site slots plugins can render into (permission `site:render`).
 * Each plugin's output is sanitised on its own before it is joined, so one plugin cannot
 * unsanitise or remove another's. A failing or slow plugin is isolated by the plugin engine.
 */

import { sanitizeHeadHtml, sanitizePluginHtml } from '../content/html-sanitizer.js';
import { pluginEngine } from './plugin-engine.js';
import { pluginStyleLinks } from './plugin-assets.js';
import { pagePartLinks } from './plugin-pages.js';
import { getPublicSiteSettings } from '../content/public-content-service.js';
import { readUiTokens, uiTokenStyleTag } from '../../../shared/ui-tokens.js';
import { getEnvConfig } from '../../config/env.js';
import { consentBannerHtml, consentBannerSpecOf, currentConsent, currentConsentCategories, type ConsentCategory, type ConsentChoice } from './consent.js';

export const SITE_SLOTS = ['head', 'body:start', 'body:end', 'post:after-content'] as const;
export type SiteSlot = (typeof SITE_SLOTS)[number];

/** Post fields a plugin sees. Never the body: plugins render around content, not inside it. */
export interface SlotPost {
  id: string;
  type: string;
  slug: string;
  title: string;
}

export interface SlotContext {
  slot: SiteSlot;
  path: string;
  /** Absolute public URL of the page (SITE_URL + path), e.g. for share links. */
  url: string;
  /** The visitor's cookie choice (`POST /api/v1/consent`), null until they choose. */
  consent: ConsentChoice | null;
  /** Optional categories the visitor allowed (functional/analytics/marketing), null until they choose. */
  consentCategories: ConsentCategory[] | null;
  post?: SlotPost;
}

/** Any post shape the themes hold (ThemePost or PublicPostDTO). */
export interface SlotPostInput {
  id: string;
  slug: string;
  title: string;
  type?: string;
  postTypeSlug?: string;
  locked?: boolean;
}

export function isSiteSlot(name: unknown): name is SiteSlot {
  return typeof name === 'string' && (SITE_SLOTS as readonly string[]).includes(name);
}

/** Engine filter name. The ':' keeps it out of reach of `hooks:<name>` (hook names are [a-z0-9_]). */
export function slotFilterName(slot: SiteSlot): string {
  return `site_slot:${slot}`;
}

/** Slots where a handler may answer `{ consentBanner: {...} }` and Mayo builds the banner form. */
const BANNER_SLOTS: readonly SiteSlot[] = ['body:start', 'body:end'];

export const CONSENT_SCRIPT_CATEGORIES = ['necessary', 'functional', 'analytics', 'marketing'] as const;
export type ConsentScriptCategory = (typeof CONSENT_SCRIPT_CATEGORIES)[number];

/** Slots where a handler may register category-gated scripts. */
const SCRIPT_SLOTS: readonly SiteSlot[] = ['head', 'body:end'];

/**
 * Category-registered scripts (task 120): a slot handler may return
 * `{ scripts: [{ src, category }] }` instead of (or beside) HTML. Mayo emits
 * a `<script defer>` tag only when the visitor's choice allows that category,
 * so an analytics/marketing script is absent from the HTML before consent —
 * not merely unloaded. `necessary` always loads; with the binary choice,
 * `accepted` allows every category and anything else allows only necessary.
 * When the context carries `consentCategories` (per-category choices), those
 * decide. Sources are same-site `.js` paths only (the CSP is
 * `script-src 'self'`; a plugin serves its file from `/plugin-assets/…`).
 */
export function consentScriptTags(slot: SiteSlot, value: unknown, context?: unknown): string {
  if (!SCRIPT_SLOTS.includes(slot) || !value || typeof value !== 'object') return '';
  const scripts = (value as { scripts?: unknown }).scripts;
  if (!Array.isArray(scripts)) return '';
  const c = (context ?? {}) as { consent?: unknown; consentCategories?: unknown };
  const chosen = Array.isArray(c.consentCategories)
    ? new Set(c.consentCategories.filter((x): x is string => typeof x === 'string'))
    : null;
  const allowed = (category: ConsentScriptCategory): boolean =>
    category === 'necessary' || (chosen ? chosen.has(category) : c.consent === 'accepted');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of scripts.slice(0, 10)) {
    const e = (entry ?? {}) as { src?: unknown; category?: unknown };
    const category = CONSENT_SCRIPT_CATEGORIES.find((x) => x === e.category);
    const src = typeof e.src === 'string' ? e.src.trim() : '';
    if (!category || !allowed(category) || seen.has(src)) continue;
    if (!/^\/[A-Za-z0-9\-._~%!$&'()*+,;=:@/]+\.js(?:\?[A-Za-z0-9\-._~%!$&'()*+,;=:@/?]*)?$/.test(src)) continue;
    if (src.startsWith('//') || src.includes('..')) continue;
    seen.add(src);
    out.push(`<script src="${src.replace(/"/g, '&quot;')}" defer data-mayo-consent-category="${category}"></script>`);
  }
  return out.join('\n');
}

export function sanitizeSlotHtml(slot: SiteSlot, html: unknown, context?: unknown): string {
  const banner = consentBannerSpecOf(html);
  if (banner) {
    const c = (context ?? {}) as { path?: unknown; consent?: unknown };
    const consent = c.consent === 'accepted' || c.consent === 'declined' ? c.consent : null;
    const rest = sanitizeSlotHtml(slot, (html as { html?: unknown }).html, context);
    const scripts = consentScriptTags(slot, html, context);
    if (!BANNER_SLOTS.includes(slot)) return [rest, scripts].filter(Boolean).join('\n');
    return [rest, scripts, consentBannerHtml(banner, typeof c.path === 'string' ? c.path : '/', consent)]
      .filter(Boolean)
      .join('\n');
  }
  const scripts = consentScriptTags(slot, html, context);
  const inner = html && typeof html === 'object' ? (html as { html?: unknown }).html : html;
  if (typeof inner !== 'string' || !inner) return scripts;
  const cleaned = slot === 'head' ? sanitizeHeadHtml(inner) : sanitizePluginHtml(inner);
  return [cleaned, scripts].filter(Boolean).join('\n');
}

/** Renders every plugin's output for a slot. Returns '' for unknown slots and for locked posts. */
export async function renderSlot(
  slot: string,
  context: { path?: string; post?: SlotPostInput | null } = {}
): Promise<string> {
  if (!isSiteSlot(slot)) return '';
  const post = context.post ?? undefined;
  // Members-only post the viewer cannot read: nothing about it goes to plugins after the content.
  if (post?.locked && slot === 'post:after-content') return '';
  const ctx: SlotContext = {
    slot,
    path: context.path ?? '/',
    url: `${getEnvConfig().SITE_URL.replace(/\/+$/, '')}${context.path ?? '/'}`,
    consent: currentConsent(),
    consentCategories: currentConsentCategories(),
    ...(post
      ? { post: { id: post.id, type: post.type ?? post.postTypeSlug ?? 'post', slug: post.slug, title: post.title } }
      : {}),
  };
  const out = await pluginEngine.filters.apply(slotFilterName(slot), '', ctx);
  const html = typeof out === 'string' ? out : '';
  // Mayo's page parts and the stylesheets of active plugins (plugin.json assets.styles): made by Mayo, not by plugin code.
  // The look chosen in Admin → Customise (corners, buttons) comes last, so it wins over a stylesheet's own default.
  return slot === 'head' ? [html, pagePartLinks(), pluginStyleLinks(), uiTokenStyleTag((await getPublicSiteSettings().catch(() => null))?.uiTokens ?? readUiTokens({}))].filter(Boolean).join('\n') : html;
}
