/**
 * @module services/cache/conditional.ts
 * @description Conditional GET for public text documents (robots.txt, sitemap, feeds, llms.txt,
 * security.txt) and JSON API answers: a weak ETag over the exact body, `304` when the caller's
 * `If-None-Match` already holds it, and cache headers a CDN can act on (`Cache-Tag` for purge by
 * tag, task 122). Bodies here are small and already cached in memory, so hashing is cheap.
 */

import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';

/** Weak validator for a body: `W/"<sha256 prefix>"`. Weak, because compression may re-encode it. */
export function etagFor(body: string | Buffer): string {
  return `W/"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
}

/** True when an `If-None-Match` header (list, `*`, weak or strong) already holds `etag`. */
export function ifNoneMatchHits(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const bare = etag.replace(/^W\//, '');
  return header
    .split(',')
    .map((part) => part.trim())
    .some((part) => part === '*' || part.replace(/^W\//, '') === bare);
}

export interface PublicTextOptions {
  contentType: string;
  /** Seconds a shared cache may keep it before revalidating. */
  maxAgeSeconds?: number;
  /** CDN purge tags, e.g. `['mayo-sitemap']`. Sent as one `Cache-Tag` header. */
  cacheTags?: string[];
  /** Indexing is off: still serve (feed readers keep working), but say noindex. */
  noindex?: boolean;
}

/**
 * Sends a public text document with ETag/304 and cache headers. Returns true when it answered
 * `304` (no body), false when it sent the body. HEAD is answered by Express from the GET route.
 */
export function sendPublicText(req: Request, res: Response, body: string, options: PublicTextOptions): boolean {
  const etag = etagFor(body);
  res.setHeader('ETag', etag);
  // s-maxage states the shared-cache lifetime outright (task 121), the same
  // value a shared cache would otherwise take from max-age.
  const rawAge = options.maxAgeSeconds ?? 300;
  const maxAge = Number.isFinite(rawAge) ? Math.max(0, Math.floor(rawAge)) : 300;
  res.setHeader(
    'Cache-Control',
    `public, max-age=${maxAge}, s-maxage=${maxAge}, stale-while-revalidate=60`
  );
  if (options.cacheTags?.length) res.setHeader('Cache-Tag', options.cacheTags.join(','));
  if (options.noindex) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
    res.status(304).end();
    return true;
  }
  res.type(options.contentType).send(body);
  return false;
}
