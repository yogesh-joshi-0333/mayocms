/**
 * @module http/etag.ts
 * @description Strong ETags for REST answers (task 141): a hash of the exact
 * data value being sent, so `If-None-Match` revalidation and `If-Match`
 * write guards agree across models, posts and settings.
 */

import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { API_VERSION } from './api-version.js';

/** Strong ETag of a response body value (a record, a list page, settings). */
export const etagOf = (value: unknown): string =>
  `"${createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('hex')}"`;

/** Strong ETag of a rendered HTML page (task 121), for public page revalidation. */
export const etagOfHtml = (html: string): string =>
  `"${createHash('sha256').update(html).digest('hex')}"`;

/**
 * True when an If-None-Match header value covers `etag` (`*` covers any
 * existing record). Weak comparison, as RFC 9110 allows for revalidation:
 * `W/"x"` covers `"x"`.
 */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((part) => {
    const tag = part.trim().replace(/^W\//, '');
    return tag === '*' || tag === etag;
  });
}

/**
 * True when an If-Match header value covers `etag` under strong comparison:
 * a weak tag (`W/"…"`) never satisfies a write guard, so a caller holding
 * only a weak validator cannot overwrite a record it has not strongly read,
 * and a write guarded by one must be refused, not waved through.
 */
export function etagStrongMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((part) => {
    const tag = part.trim();
    return tag === '*' || tag === etag;
  });
}

/**
 * Sets the ETag for `data`; when the caller already holds that version
 * (`If-None-Match`), answers 304 and returns true (nothing more to send).
 */
export function answerNotModified(req: Request, res: Response, data: unknown): boolean {
  const etag = etagOf(data);
  res.set('ETag', etag);
  if (etagMatches(req.header('if-none-match'), etag)) {
    res.status(304).end();
    return true;
  }
  return false;
}

/**
 * Write guard (task 141): true when the caller sent `If-Match` and it does
 * not cover the record's current ETag — the caller must answer 412 and
 * write nothing. No header = no guard (backward compatible).
 */
export function ifMatchFailed(req: Request, current: unknown): boolean {
  const header = req.header('if-match');
  return header !== undefined && !etagStrongMatches(header, etagOf(current));
}

/**
 * `If-Match` write guard (task 141): with no header the write proceeds as
 * before; with one, `current` must still be the version the caller read.
 * Answers 412 and returns false when it is not. Read-then-write, like the
 * other non-model guards — it catches a stale editor, not a race in flight.
 */
export function ifMatchOk(req: Request, res: Response, current: unknown, noun = 'record'): boolean {
  const header = req.header('if-match');
  if (!header) return true;
  if (etagStrongMatches(header, etagOf(current))) return true;
  res.status(412).json({
    success: false,
    error: { code: 'PRECONDITION_FAILED', message: `This ${noun} changed since you read it. Read it again and retry.`, httpStatus: 412 },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
  return false;
}
