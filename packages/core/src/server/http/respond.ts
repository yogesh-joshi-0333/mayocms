/**
 * @module http/respond.ts
 * @description One place for the standard REST envelope (`{ success, data|error, meta }`), so
 * routes stop repeating it by hand. Output is identical to the hand-written envelopes.
 */

import type { Request, Response } from 'express';

import { API_VERSION } from './api-version.js';

function meta(extra?: Record<string, unknown>): { timestamp: string; version: string } & Record<string, unknown> {
  return { timestamp: new Date().toISOString(), version: API_VERSION, ...extra };
}

/** Sends `{ success: true, data, meta }` (default status 200); `extraMeta` adds e.g. `pagination`. */
export function sendOk<T>(res: Response, data: T, status = 200, extraMeta?: Record<string, unknown>): void {
  res.status(status).json({ success: true, data, meta: meta(extraMeta) });
}

/** Sends `{ success: false, error: { code, message, details?, httpStatus }, meta }`. */
export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const error: Record<string, unknown> = { code, message };
  if (details !== undefined) error.details = details;
  error.httpStatus = status;
  res.status(status).json({ success: false, error, meta: meta() });
}

/**
 * RFC 8288 `Link` header for a paged list (task 140): first/prev/next/last,
 * keeping the caller's other query parameters (filters, sort, limit) and
 * replacing `page` in place. Non-string query values (nested objects) are
 * dropped rather than stringified.
 */
export function paginationLinkHeader(
  path: string,
  query: Record<string, unknown>,
  pagination: { page: number; totalPages: number }
): string {
  const totalPages = Math.max(1, pagination.totalPages);
  const page = Math.min(Math.max(1, pagination.page), totalPages);
  const urlFor = (target: number): string => {
    const params = new URLSearchParams();
    let placed = false;
    for (const [key, value] of Object.entries(query)) {
      if (key === 'page') {
        params.set('page', String(target));
        placed = true;
      } else if (typeof value === 'string') {
        params.append(key, value);
      } else if (Array.isArray(value)) {
        for (const item of value) if (typeof item === 'string') params.append(key, item);
      }
    }
    if (!placed) params.set('page', String(target));
    return `${path}?${params.toString()}`;
  };
  const links: Array<[string, number]> = [['first', 1]];
  if (page > 1) links.push(['prev', page - 1]);
  if (page < totalPages) links.push(['next', page + 1]);
  links.push(['last', totalPages]);
  return links.map(([rel, target]) => `<${urlFor(target)}>; rel="${rel}"`).join(', ');
}

/** Sets the `Link` header for a paged list answer; call before sending the body. */
export function setPaginationLinks(
  req: Request,
  res: Response,
  pagination: { page: number; totalPages: number }
): void {
  // baseUrl + path: inside a mounted router req.path alone drops the mount prefix.
  res.set('Link', paginationLinkHeader(`${req.baseUrl}${req.path}`, req.query as Record<string, unknown>, pagination));
}
