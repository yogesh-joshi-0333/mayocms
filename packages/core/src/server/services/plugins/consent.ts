/**
 * @module services/plugins/consent.ts
 * @description Cookie consent (TASKS R4a). Plugins cannot run scripts or render forms, so Mayo does the
 * parts that need them: `POST /api/v1/consent` (a plain form, no JavaScript) stores the visitor's choice
 * in the `mayo_consent` cookie and sends them back to the page; slot handlers see it as `consent`
 * (`'accepted' | 'declined' | null`); a slot handler may return `{ consentBanner: {...} }` and Mayo
 * builds the banner form itself from escaped text (shown only while there is no choice yet).
 * The public page cache keeps one copy per choice (see app.ts).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { sanitizeAllowedHref } from '../content/html-sanitizer.js';
import { escapeHtml } from '../content/tiptap-html.js';
import { getEnvConfig } from '../../config/env.js';

export const CONSENT_COOKIE = 'mayo_consent';
export const CONSENT_PATH = '/api/v1/consent';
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

// On globalThis because the Astro SSR bundles carry their own copy of this module.
const g = globalThis as unknown as { __mayo_consent__?: AsyncLocalStorage<ConsentChoice> };
const consentStore = (g.__mayo_consent__ ??= new AsyncLocalStorage<ConsentChoice>());

/** Choice of the visitor of the current request, or null. */
export function currentConsent(): ConsentChoice | null {
  return consentStore.getStore() ?? null;
}

/** Makes the visitor's choice visible to everything that renders this request (slots in every theme). */
export function consentMiddleware() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const choice = consentFromCookieHeader(req.headers.cookie);
    if (choice) consentStore.run(choice, () => next());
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
    if (choice === 'reset') {
      res.clearCookie(CONSENT_COOKIE, { httpOnly: true, sameSite: 'lax', secure, path: '/' });
    } else if (isChoice(choice)) {
      res.cookie(CONSENT_COOKIE, choice, { httpOnly: true, sameSite: 'lax', secure, maxAge: CONSENT_MAX_AGE_MS, path: '/' });
    } else {
      res.status(400).type('text/plain').send('Unknown choice.');
      return;
    }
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
  const href = typeof spec.policyUrl === 'string' ? sanitizeAllowedHref(spec.policyUrl.trim()) : null;
  const policy = href ? ` <a href="${escapeHtml(href)}">${plain(spec.policyLabel, 'Privacy policy', 60)}</a>` : '';
  return (
    `<section class="mayo-consent" aria-label="Cookie consent">` +
    `<form method="post" action="${CONSENT_PATH}">` +
    `<p class="mayo-consent-text">${plain(spec.text, 'This site uses cookies.', 600)}${policy}</p>${back}` +
    `<div class="mayo-consent-actions">` +
    `<button type="submit" name="choice" value="accepted">${plain(spec.acceptLabel, 'Accept', 40)}</button>` +
    `<button type="submit" name="choice" value="declined">${plain(spec.declineLabel, 'Decline', 40)}</button>` +
    `</div></form></section>`
  );
}

/** A slot answer that asks Mayo for the banner, or null for a normal HTML answer. */
export function consentBannerSpecOf(out: unknown): ConsentBannerSpec | null {
  if (!out || typeof out !== 'object' || Array.isArray(out)) return null;
  const spec = (out as { consentBanner?: unknown }).consentBanner;
  return spec && typeof spec === 'object' && !Array.isArray(spec) ? (spec as ConsentBannerSpec) : null;
}
