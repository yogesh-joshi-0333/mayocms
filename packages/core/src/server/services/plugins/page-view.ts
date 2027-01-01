/**
 * @module services/plugins/page-view.ts
 * @description The `page_view` action (TASKS R4c): tells plugins (privacy-friendly analytics) that a visitor
 * saw a public HTML page. Mounted before the public route cache, so cached pages count too. Fires after the
 * response is sent (never delays it), only for successful GET pages, never for bots or link previews.
 * Payload: `{ path, referrerHost, country }`: no IP address, cookie, user agent or query string.
 * `country` is a two-letter code only when the host/CDN in front of Mayo sends one
 * (`CF-IPCountry`, `X-Vercel-IP-Country`, `CloudFront-Viewer-Country`); Mayo never
 * works it out from the visitor's address itself.
 */

import type { NextFunction, Request, Response } from 'express';
import { isReservedPath } from '../content/redirect-service.js';
import { fireHook } from './core-hooks.js';

/** Crawlers, link previews, uptime checks and command-line clients: not a person reading the page. */
const BOT_AGENT = /bot|crawl|spider|slurp|archiver|preview|facebookexternalhit|embedly|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|java\/|go-http|okhttp|axios|node-fetch|undici|libwww|httpclient/i;

export function isBotAgent(userAgent: string | undefined): boolean {
  return !userAgent || BOT_AGENT.test(userAgent);
}

/** The host of a Referer header, or null when it is missing or not an http(s) address. */
export function referrerHostOf(referer: string | undefined): string | null {
  if (!referer) return null;
  try {
    const url = new URL(referer);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** A host name for comparing two addresses of the same site: no port, no `www.`, no trailing dot. */
function siteHostName(host: string | undefined): string | null {
  if (!host) return null;
  try {
    const name = new URL(`http://${host.trim()}`).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
    return name || null;
  } catch {
    return null;
  }
}

/**
 * The linking site's host, or null when there is none — including a link from
 * this site itself. Moving between a site's own pages is not a visit from
 * another site, so visitor stats must not list the site as its own referrer
 * (or count the view under an "other site" source). The `www.` and bare
 * addresses of the site are the same site; a subdomain is another site.
 */
export function externalReferrerHost(referer: string | undefined, ownHost: string | undefined): string | null {
  const referrerHost = referrerHostOf(referer);
  if (!referrerHost) return null;
  const own = siteHostName(ownHost);
  return own && siteHostName(referrerHost) === own ? null : referrerHost;
}

const COUNTRY_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country'] as const;

/**
 * The visitor's country as a two-letter code, only from a header the host/CDN
 * in front of Mayo sets. Unknown (`XX`), Tor (`T1`) and anything that is not
 * exactly two letters give null (a later header may still give a real code);
 * no address is ever read or stored.
 */
export function countryOfHeaders(headers: Record<string, string | string[] | undefined>): string | null {
  for (const name of COUNTRY_HEADERS) {
    const raw = headers[name];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim().toUpperCase();
    if (value && /^[A-Z]{2}$/.test(value) && value !== 'XX' && value !== 'T1') return value;
  }
  return null;
}

/**
 * A visitor who sent Do Not Track (`DNT: 1`) or Global Privacy Control (`Sec-GPC: 1`)
 * asked not to be counted: the `page_view` hook (and therefore visitor stats) stays silent
 * for them, whatever a plugin would have done with it. Consent categories are separate —
 * this is the browser-level signal, honoured before any plugin sees the view.
 */
export function hasPrivacySignal(headers: Record<string, string | string[] | undefined>): boolean {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim();
  return first(headers.dnt) === '1' || first(headers['sec-gpc']) === '1';
}

function isPrefetch(req: Request): boolean {
  const purpose = `${req.get('sec-purpose') ?? ''} ${req.get('purpose') ?? ''} ${req.get('x-moz') ?? ''}`.toLowerCase();
  return purpose.includes('prefetch') || purpose.includes('prerender');
}

export function pageViewMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (
      req.method !== 'GET' ||
      isReservedPath(req.path) ||
      req.path.startsWith('/_astro') ||
      req.query.mayo_preview !== undefined ||
      isPrefetch(req) ||
      hasPrivacySignal(req.headers) ||
      isBotAgent(req.get('user-agent'))
    ) {
      next();
      return;
    }
    const path = req.path;
    const referrerHost = externalReferrerHost(req.get('referer'), req.get('host'));
    const country = countryOfHeaders(req.headers);
    res.once('finish', () => {
      if (res.statusCode !== 200) return;
      if (!String(res.getHeader('content-type') ?? '').includes('text/html')) return;
      fireHook('page_view', { path, referrerHost, country });
    });
    next();
  };
}
