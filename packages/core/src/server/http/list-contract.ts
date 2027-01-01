/**
 * @module http/list-contract.ts
 * @description Shared list-query contract pieces (task 140): `fields=`
 * sparse fieldsets, whitelisted `sort=`/`-sort=`, and strict boolean
 * filters. Unknown names are refused with 422 + `error.details` instead
 * of being silently ignored, so a typo never looks like an empty list.
 */

import type { Response } from 'express';
import { API_VERSION } from './api-version.js';

export interface ListQueryError {
  path: string;
  message: string;
}

/** Sends the standard 422 list-query refusal. Returns true (already sent). */
export function sendListQueryError(res: Response, details: ListQueryError[]): true {
  res.status(422).json({
    success: false,
    error: {
      code: 'VALIDATION_ERROR',
      message: details[0]?.message ?? 'Invalid list query.',
      details,
      httpStatus: 422,
    },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
  return true;
}

const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/**
 * Parses `?fields=a,b` against a whitelist. `idField` is always kept so a
 * sparse row can still be addressed. Returns null after sending a 422.
 */
export function parseFields(
  res: Response,
  raw: unknown,
  allowed: readonly string[],
  idField = 'id'
): string[] | null | undefined {
  if (raw !== undefined && typeof raw !== 'string') {
    sendListQueryError(res, [{ path: 'fields', message: 'fields must be given once, as a comma-separated list.' }]);
    return null;
  }
  const text = asString(raw);
  if (text === undefined) return undefined;
  const fields = [...new Set(text.split(',').map((f) => f.trim()).filter(Boolean))];
  const unknown = fields.filter((f) => !allowed.includes(f));
  if (fields.length === 0 || unknown.length > 0) {
    sendListQueryError(res, [
      {
        path: 'fields',
        message:
          unknown.length > 0
            ? `Unknown field(s): ${unknown.join(', ')}. Allowed: ${allowed.join(', ')}.`
            : `fields must name at least one of: ${allowed.join(', ')}.`,
      },
    ]);
    return null;
  }
  return fields.includes(idField) ? fields : [idField, ...fields];
}

/** Keeps only the named keys of each row (order follows `fields`). */
export function applyFields<T extends object>(rows: T[], fields: string[] | undefined): Array<Partial<T>> {
  if (!fields) return rows;
  return rows.map((row) => {
    const source = row as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const field of fields) if (field in source) out[field] = source[field];
    return out as Partial<T>;
  });
}

export interface ParsedSort {
  field: string;
  direction: 'asc' | 'desc';
}

/** Parses `?sort=name` / `?sort=-createdAt` against a whitelist; 422 on unknown. */
export function parseSort(
  res: Response,
  raw: unknown,
  allowed: readonly string[]
): ParsedSort | null | undefined {
  if (raw !== undefined && typeof raw !== 'string') {
    sendListQueryError(res, [{ path: 'sort', message: 'sort must be given once.' }]);
    return null;
  }
  const text = asString(raw);
  if (text === undefined) return undefined;
  const direction = text.startsWith('-') ? 'desc' : 'asc';
  const field = text.replace(/^[+-]/, '');
  if (!allowed.includes(field)) {
    sendListQueryError(res, [
      { path: 'sort', message: `Unknown sort '${text}'. Allowed: ${allowed.join(', ')} (prefix with - for descending).` },
    ]);
    return null;
  }
  return { field, direction };
}

/** Parses a strict `?active=true|false` filter; anything else is a 422. */
export function parseBooleanFilter(
  res: Response,
  raw: unknown,
  name: string
): boolean | null | undefined {
  if (raw !== undefined && typeof raw !== 'string') {
    sendListQueryError(res, [{ path: name, message: `${name} must be given once, as true or false.` }]);
    return null;
  }
  const text = asString(raw);
  if (text === undefined) return undefined;
  if (text === 'true') return true;
  if (text === 'false') return false;
  sendListQueryError(res, [{ path: name, message: `${name} must be true or false.` }]);
  return null;
}

/** Trimmed `?search=` text, capped so a huge needle cannot slow the scan. */
export function parseSearch(raw: unknown): string | undefined {
  const text = asString(raw)?.trim().slice(0, 200);
  return text ? text : undefined;
}
