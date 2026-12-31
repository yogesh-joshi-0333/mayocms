/**
 * @module services/plugins/consent.ts
 * @description Cookie consent (TASKS R4a). Plugins cannot run scripts or render forms, so Mayo does the
 * parts that need them: `POST /api/v1/consent` (a plain form, no JavaScript) stores the visitor's choice
 * in the `mayo_consent` cookie and sends them back to the page; slot handlers see it as `consent`
 * (`'accepted' | 'declined' | null`); a slot handler may return `{ consentBanner: {...} }` and Mayo
 * builds the banner form itself from escaped text (shown only while there is no choice yet).
 * A `Sec-GPC: 1` signal with no stored choice counts as declined (see `/.well-known/gpc.json`).
 * The public page cache keeps one copy per choice (see app.ts).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { sanitizeAllowedHref } from '../content/html-sanitizer.js';
import { escapeHtml } from '../content/tiptap-html.js';
import { getEnvConfig } from '../../config/env.js';
import { fireHook } from './core-hooks.js';

export const CONSENT_COOKIE = 'mayo_consent';
export const CONSENT_CATEGORIES_COOKIE = 'mayo_consent_categories';
export const CONSENT_PATH = '/api/v1/consent';
/** The script a theme loads to read the choice in the browser: defines `window.mayoConsent`. */
export const CONSENT_SCRIPT_PATH = '/mayo-consent.js';
/**
 * Optional cookie categories a visitor can allow one by one (task 120). `necessary` is always
 * allowed and never stored. Accept-all stores every category, decline stores none, and a
 * partial choice stores just the ticked ones; the older binary cookie then reads `declined`
 * unless every category was allowed, so a plugin that only knows accepted/declined never
 * loads optional scripts on a partial yes.
 */
export const CONSENT_CATEGORIES = ['functional', 'analytics', 'marketing'] as const;
export type ConsentCategory = (typeof CONSENT_CATEGORIES)[number];
const CONSENT_VALUES = ['accepted', 'declined'] as const;
export type ConsentChoice = (typeof CONSENT_VALUES)[number];
/** About six months, a common upper limit for remembering a consent choice. */
const CONSENT_MAX_AGE_MS = 180 * 86_400_000;

function isChoice(value: unknown): value is ConsentChoice {
  return typeof value === 'string' && (CONSENT_VALUES as readonly string[]).includes(value);
}

/** The visitor's stored choice from a Cookie header, or null (no cookie or an unknown value). */
export function consentFromCookieHeader(header: string | undefined): ConsentChoice | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1 || part.slice(0, eq).trim() !== CONSENT_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    return isChoice(value) ? value : null;
  }
  return null;
}

function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    return part.slice(eq + 1).trim();
  }
  return null;
}

/** Only known categories, in the fixed order, de-duplicated. Junk entries are dropped. */
export function parseConsentCategories(raw: unknown): ConsentCategory[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const wanted = new Set(list.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : '')));
  return CONSENT_CATEGORIES.filter((c) => wanted.has(c));
}

/**
 * Categories the visitor allowed, or null until they choose. A stored category list wins;
 * visitors who chose before categories existed read as all (accepted) or none (declined).
 */
export function consentCategoriesFromCookieHeader(header: string | undefined): ConsentCategory[] | null {
  const stored = cookieValue(header, CONSENT_CATEGORIES_COOKIE);
  if (stored !== null) return stored === 'none' ? [] : parseConsentCategories(stored);
  const choice = consentFromCookieHeader(header);
  if (choice === 'accepted') return [...CONSENT_CATEGORIES];
  if (choice === 'declined') return [];
  return null;
}

export interface ConsentState {
  choice: ConsentChoice;
  categories: ConsentCategory[];
}

/** True when the browser sends the Global Privacy Control signal (`Sec-GPC: 1`). */
export function hasGpcSignal(header: string | string[] | undefined): boolean {
  return (Array.isArray(header) ? header[0] : header)?.trim() === '1';
}

/**
 * The choice for one request: an explicit cookie choice always wins; with none, a GPC
 * signal counts as declined (no cookie is stored, so turning GPC off asks again).
 */
export function consentForRequest(cookieHeader: string | undefined, gpcHeader: string | string[] | undefined): ConsentChoice | null {
  return consentFromCookieHeader(cookieHeader) ?? (hasGpcSignal(gpcHeader) ? 'declined' : null);
}

// On globalThis because the Astro SSR bundles carry their own copy of this module.
const g = globalThis as unknown as { __mayo_consent__?: AsyncLocalStorage<ConsentState> };
const consentStore = (g.__mayo_consent__ ??= new AsyncLocalStorage<ConsentState>());

/** Choice of the visitor of the current request, or null. */
export function currentConsent(): ConsentChoice | null {
  return consentStore.getStore()?.choice ?? null;
}

/** Categories allowed by the visitor of the current request, or null until they choose. */
export function currentConsentCategories(): ConsentCategory[] | null {
  return consentStore.getStore()?.categories ?? null;
}

/** Makes the visitor's choice visible to everything that renders this request (slots in every theme). */
export function consentMiddleware() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const choice = consentForRequest(req.headers.cookie, req.headers['sec-gpc']);
    if (choice) consentStore.run({ choice, categories: consentCategoriesFromCookieHeader(req.headers.cookie) ?? (choice === 'accepted' ? [...CONSENT_CATEGORIES] : []) }, () => next());
    else next();
  };
}

/** A local path to go back to; anything else (other sites, `//host`, `/\host`, control characters) is `/`. */
export function safeBackPath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2000) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(raw)) return '/';
  return raw;
}

/** True when the form came from this site (or the browser sent no Origin/Referer at all). */
function sameSite(req: Request): boolean {
  const source = req.get('origin') ?? req.get('referer');
  if (source === undefined) return true;
  let origin: string;
  try {
    origin = new URL(source).origin;
  } catch {
    return false;
  }
  const own = new Set([`${req.protocol}://${req.get('host') ?? ''}`]);
  try {
    own.add(new URL(getEnvConfig().SITE_URL).origin);
  } catch {
    /* SITE_URL is checked at start-up */
  }
  return own.has(origin);
}

/** `POST /api/v1/consent` with `choice` = accepted | declined | reset and `back` = the page to return to. */
export function consentRoute() {
  return (req: Request, res: Response): void => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!sameSite(req)) {
      res.status(403).type('text/plain').send('This form must be sent from this site.');
      return;
    }
    const choice = body.choice;
    const secure = getEnvConfig().SITE_URL.startsWith('https://');
    const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, secure, maxAge: CONSENT_MAX_AGE_MS, path: '/' };
    if (choice === 'reset') {
      res.clearCookie(CONSENT_COOKIE, { httpOnly: true, sameSite: 'lax', secure, path: '/' });
      res.clearCookie(CONSENT_CATEGORIES_COOKIE, { httpOnly: true, sameSite: 'lax', secure, path: '/' });
    } else if (isChoice(choice) || choice === 'custom') {
      // `custom` carries the ticked `category` boxes; accept-all and decline are its two ends.
      const categories =
        choice === 'custom' ? parseConsentCategories(body.category) : choice === 'accepted' ? [...CONSENT_CATEGORIES] : [];
      const binary: ConsentChoice = categories.length === CONSENT_CATEGORIES.length ? 'accepted' : 'declined';
      res.cookie(CONSENT_COOKIE, binary, cookieOptions);
      res.cookie(CONSENT_CATEGORIES_COOKIE, categories.length > 0 ? categories.join(',') : 'none', cookieOptions);
    } else {
      res.status(400).type('text/plain').send('Unknown choice.');
      return;
    }
    // Plugins gating optional scripts on consent hear about the change (choice only, no identity).
    fireHook('consent_changed', { choice });
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(303, safeBackPath(body.back));
  };
}

export interface ConsentBannerSpec {
  text?: unknown;
  acceptLabel?: unknown;
  declineLabel?: unknown;
  policyUrl?: unknown;
  policyLabel?: unknown;
  /** Shown as a small "change my choice" button once the visitor has chosen; leave out for none. */
  settingsLabel?: unknown;
  /**
   * Show one tick-box per category (`true` for functional/analytics/marketing, or the list to
   * show) with a "Save choices" button. Leave out for the plain accept/decline banner.
   */
  categories?: unknown;
  saveLabel?: unknown;
}

const CATEGORY_LABELS: Record<ConsentCategory, string> = {
  functional: 'Functional',
  analytics: 'Analytics',
  marketing: 'Marketing',
};

function bannerCategories(spec: ConsentBannerSpec): ConsentCategory[] {
  if (spec.categories === true) return [...CONSENT_CATEGORIES];
  if (Array.isArray(spec.categories)) return parseConsentCategories(spec.categories);
  return [];
}

function plain(value: unknown, fallback: string, max: number): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  return escapeHtml(text || fallback);
}

/**
 * The banner Mayo builds for a `{ consentBanner }` slot answer: every text escaped, the policy link
 * through the normal link check, the form always posts to Mayo's own consent route.
 */
export function consentBannerHtml(spec: ConsentBannerSpec, path: string, consent: ConsentChoice | null): string {
  const back = `<input type="hidden" name="back" value="${escapeHtml(safeBackPath(path))}" />`;
  if (consent) {
    if (typeof spec.settingsLabel !== 'string' || !spec.settingsLabel.trim()) return '';
    return (
      `<form class="mayo-consent-settings" method="post" action="${CONSENT_PATH}">${back}` +
      `<button type="submit" name="choice" value="reset">${plain(spec.settingsLabel, 'Cookie settings', 40)}</button></form>`
    );
  }
  const categories = bannerCategories(spec);
  const categoryBoxes =
    categories.length > 0
      ? `<fieldset class="mayo-consent-categories"><legend>Cookies</legend>` +
        `<label><input type="checkbox" checked disabled /> Necessary</label>` +
        categories
          .map((c) => `<label><input type="checkbox" name="category" value="${c}" /> ${CATEGORY_LABELS[c]}</label>`)
          .join('') +
        `</fieldset>`
      : '';
  const href = typeof spec.policyUrl === 'string' ? sanitizeAllowedHref(spec.policyUrl.trim()) : null;
  const policy = href ? ` <a href="${escapeHtml(href)}">${plain(spec.policyLabel, 'Privacy policy', 60)}</a>` : '';
  return (
    `<section class="mayo-consent" aria-label="Cookie consent">` +
    `<form method="post" action="${CONSENT_PATH}">` +
    `<p class="mayo-consent-text">${plain(spec.text, 'This site uses cookies.', 600)}${policy}</p>${back}` +
    categoryBoxes +
    `<div class="mayo-consent-actions">` +
    `<button type="submit" name="choice" value="accepted">${plain(spec.acceptLabel, 'Accept', 40)}</button>` +
    `<button type="submit" name="choice" value="declined">${plain(spec.declineLabel, 'Decline', 40)}</button>` +
    (categories.length > 0
      ? `<button type="submit" name="choice" value="custom">${plain(spec.saveLabel, 'Save choices', 40)}</button>`
      : '') +
    `</div></form></section>`
  );
}

/** A slot answer that asks Mayo for the banner, or null for a normal HTML answer. */
export function consentBannerSpecOf(out: unknown): ConsentBannerSpec | null {
  if (!out || typeof out !== 'object' || Array.isArray(out)) return null;
  const spec = (out as { consentBanner?: unknown }).consentBanner;
  return spec && typeof spec === 'object' && !Array.isArray(spec) ? (spec as ConsentBannerSpec) : null;
}

/**
 * The `/mayo-consent.js` body for one visitor: `window.mayoConsent` with the stored choice,
 * the allowed categories (`necessary` always included once chosen) and `has(category)`.
 * The cookies themselves stay httpOnly; this script is how browser code reads the choice,
 * and it is served `private, no-store` because it differs per visitor. A `mayo-consent`
 * event fires on `window` once it loads, so late scripts can wait for it.
 */
export function consentScript(choice: ConsentChoice | null, categories: ConsentCategory[] | null): string {
  const allowed = categories === null ? [] : ['necessary', ...categories];
  const data = JSON.stringify({ choice, categories: allowed });
  return (
    `window.mayoConsent=Object.freeze(Object.assign(${data},{has:function(c){return c==='necessary'||this.categories.indexOf(c)!==-1;}}));\n` +
    `window.dispatchEvent(new CustomEvent('mayo-consent',{detail:window.mayoConsent}));\n`
  );
}
