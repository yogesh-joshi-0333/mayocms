/**
 * @module http/respond.ts
 * @description One place for the standard REST envelope (`{ success, data|error, meta }`), so
 * routes stop repeating it by hand. Output is identical to the hand-written envelopes.
 */

import type { Response } from 'express';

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
