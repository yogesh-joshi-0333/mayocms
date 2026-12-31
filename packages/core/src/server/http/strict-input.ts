/**
 * @module http/strict-input.ts
 * @description Strict request-input checks for routes that take no input, or only
 * named query parameters: anything unexpected is a 400 with `error.details`
 * naming the field, and the route does not run. Silently ignoring a mistyped
 * parameter (for example `deleteData=yes`) would do something other than what
 * the caller asked for.
 */

import type { Request, Response } from 'express';

import { sendError } from './respond.js';

export interface InputDetail {
  path: string;
  message: string;
}

/** Sends the standard 400 `VALIDATION_ERROR` envelope with field details. */
export function sendInputError(res: Response, details: InputDetail[]): void {
  sendError(res, 400, 'VALIDATION_ERROR', 'Invalid request input.', details);
}

/** True when the request carries a body with anything in it. */
export function hasNonEmptyBody(req: Request): boolean {
  const body: unknown = req.body;
  if (body === undefined || body === null) return false;
  if (Array.isArray(body)) return body.length > 0;
  if (typeof body === 'object') return Object.keys(body).length > 0;
  return String(body).trim() !== '';
}

/** Details for every query key outside `allowed`, and for a body when `allowBody` is false. */
export function unexpectedInput(req: Request, allowedQuery: string[], allowBody = false): InputDetail[] {
  const details: InputDetail[] = [];
  for (const key of Object.keys(req.query)) {
    if (!allowedQuery.includes(key)) details.push({ path: key, message: `Unknown query parameter '${key}'.` });
  }
  if (!allowBody && hasNonEmptyBody(req)) {
    const body: unknown = req.body;
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
    if (keys.length > 0) {
      for (const key of keys) details.push({ path: key, message: `This route takes no request body; '${key}' was not used.` });
    } else {
      details.push({ path: 'body', message: 'This route takes no request body.' });
    }
  }
  return details;
}

/**
 * For a route that takes no input at all: answers 400 and returns true when a
 * body or any query parameter is present, so the caller returns at once and
 * nothing is changed.
 */
export function refuseUnexpectedInput(req: Request, res: Response): boolean {
  const details = unexpectedInput(req, []);
  if (details.length === 0) return false;
  sendInputError(res, details);
  return true;
}

/**
 * Strict `page`/`limit` paging parameters: when present each must be a whole
 * number in range (a repeated parameter is refused too), instead of being
 * silently clamped or read as the default. Returns null after answering 400.
 * Other query parameters are left to the route (filters, sort, fields).
 */
export function parsePageLimit(
  req: Request,
  res: Response,
  options: { defaultLimit: number; maxLimit: number }
): { page: number; limit: number } | null {
  const details: InputDetail[] = [];
  const read = (key: 'page' | 'limit', fallback: number, max: number): number => {
    const raw = req.query[key];
    if (raw === undefined) return fallback;
    if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
      details.push({ path: key, message: `'${key}' must be a whole number from 1 to ${max}.` });
      return fallback;
    }
    const value = Number(raw);
    if (value < 1 || value > max) {
      details.push({ path: key, message: `'${key}' must be a whole number from 1 to ${max}.` });
      return fallback;
    }
    return value;
  };
  const page = read('page', 1, 100_000);
  const limit = read('limit', options.defaultLimit, options.maxLimit);
  if (details.length > 0) {
    sendInputError(res, details);
    return null;
  }
  return { page, limit };
}
