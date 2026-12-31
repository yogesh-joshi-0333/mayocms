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
 * Action routes that take no input (test, redeliver, retry, …) refuse a body
 * instead of silently ignoring it, so a client that thinks it passed an
 * option learns it did not. Returns true when the 400 was sent.
 */
export function rejectNonEmptyBody(req: Request, res: Response): boolean {
  const body: unknown = req.body;
  if (body === undefined || body === null) return false;
  if (typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0) return false;
  const keys = typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
  sendError(res, 400, 'VALIDATION_ERROR', 'This action takes no request body.', keys.map((key) => ({ path: key, message: 'Unknown field.' })));
  return true;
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

export interface PageParams {
  page: number;
  limit: number;
}

/**
 * Reads `?page=&limit=` for a list route. Absent values take the defaults; a present value that is
 * not a positive whole number is a wrong filter and answers null (the route replies 400) instead of
 * being silently clamped to a different page than the caller asked for. `limit` is capped at 500,
 * the same cap the other list routes use. Config/picker lists pass a default limit of 500 so an
 * existing caller that asks for no page still sees every menu/theme/plugin a real site can hold.
 */
export function pageParams(
  query: Record<string, unknown>,
  defaults: { limit?: number } = {}
): PageParams | null {
  const read = (value: unknown, fallback: number): number | null => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
    const n = Number(value);
    return n >= 1 ? n : null;
  };
  const page = read(query.page, 1);
  const limit = read(query.limit, defaults.limit ?? 100);
  if (page === null || limit === null) return null;
  return { page, limit: Math.min(500, limit) };
}

/** One page of an in-memory list plus the `meta.pagination` block every paged list answers with. */
export function paginate<T>(items: readonly T[], { page, limit }: PageParams): {
  items: T[];
  pagination: { total: number; page: number; limit: number; totalPages: number };
} {
  const total = items.length;
  return {
    items: items.slice((page - 1) * limit, page * limit),
    pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

/**
 * Sends a paged `{ items }` list (plus any extra data fields), or 400 when `?page`/`?limit` is not
 * a positive whole number. Sets the RFC 8288 Link header like the other paged routes.
 */
export function sendPagedItems<T>(
  req: Request,
  res: Response,
  all: readonly T[],
  options: { defaultLimit?: number; extra?: Record<string, unknown> } = {}
): void {
  const params = pageParams(req.query as Record<string, unknown>, { limit: options.defaultLimit });
  if (!params) {
    sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    return;
  }
  const { items, pagination } = paginate(all, params);
  setPaginationLinks(req, res, pagination);
  sendOk(res, { items, ...(options.extra ?? {}) }, 200, { pagination });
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

export type InputDetail = { path: string; message: string };

/**
 * Input a route would otherwise silently ignore: unknown body/query fields,
 * a body on a route that takes none, a repeated or nested query value.
 * `body: null` means no body at all; a list names the only fields allowed.
 * An absent or empty-object body is always fine (admin sends `{}`).
 */
export function unexpectedInput(
  req: Request,
  allowed: { body: readonly string[] | null; query: readonly string[] }
): InputDetail[] {
  const details: InputDetail[] = [];
  const body: unknown = req.body;
  if (body !== undefined && body !== null && !(typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0)) {
    if (typeof body !== 'object' || Array.isArray(body)) {
      details.push({ path: '(body)', message: 'Request body must be a JSON object.' });
    } else if (allowed.body === null) {
      for (const key of Object.keys(body)) details.push({ path: key, message: `Unexpected field '${key}': this route takes no body.` });
    } else {
      for (const key of Object.keys(body)) {
        if (!allowed.body.includes(key)) details.push({ path: key, message: `Unknown field '${key}'.` });
      }
    }
  }
  for (const [key, value] of Object.entries(req.query)) {
    if (!allowed.query.includes(key)) {
      details.push({ path: key, message: `Unknown query parameter '${key}'.` });
    } else if (typeof value !== 'string') {
      details.push({ path: key, message: `Query parameter '${key}' must be given once.` });
    }
  }
  return details;
}

/** Sends the 400 for `unexpectedInput` and returns true when the route must not run. */
export function refuseUnexpectedInput(
  req: Request,
  res: Response,
  allowed: { body: readonly string[] | null; query: readonly string[] }
): boolean {
  const details = unexpectedInput(req, allowed);
  if (details.length === 0) return false;
  sendError(res, 400, 'VALIDATION_ERROR', 'Unexpected input was refused; nothing was changed.', details);
  return true;
}
