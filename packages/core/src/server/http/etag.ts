/**
 * @module http/etag.ts
 * @description Strong ETags for REST answers (task 141): a hash of the exact
 * data value being sent, so `If-None-Match` revalidation and `If-Match`
 * write guards agree across models, posts and settings.
 */

import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';

/** Strong ETag of a response body value (a record, a list page, settings). */
export const etagOf = (value: unknown): string =>
  `"${createHash('sha256').update(JSON.stringify(value)).digest('hex')}"`;

/** True when an If-Match / If-None-Match header value covers `etag` (`*` covers any existing record). */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((part) => {
    const tag = part.trim().replace(/^W\//, '');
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
