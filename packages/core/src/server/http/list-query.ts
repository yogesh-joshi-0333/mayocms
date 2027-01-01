/**
 * @module http/list-query.ts
 * @description Shared list contract (task 140): one parser for page/limit
 * (perPage alias kept), sort whitelist, and `fields=` sparse fieldsets, so
 * content/media/users/comments/terms/menus answer the same way. Unknown
 * sort/field/order values are 422 with details (never silently ignored);
 * page/limit keep the old forgiving clamping for backward compatibility.
 */

import type { Response } from 'express';
import { sendError } from './respond.js';

export interface ListQuery {
  page: number;
  limit: number;
  offset: number;
  sort: string;
  order: 'asc' | 'desc';
  /** Sparse fieldset, or null for the full record. `id` is always kept. */
  fields: string[] | null;
}

export class ListQueryError extends Error {
  readonly details: Array<{ path: string; code: string; message: string }>;
  constructor(details: ListQueryError['details']) {
    super(details[0]?.message ?? 'Invalid list query.');
    this.name = 'ListQueryError';
    this.details = details;
  }
}

const intOr = (value: unknown, fallback: number): number => {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export interface ListQueryOptions {
  /** Allowed sort keys; the first is not special, `defaultSort` is. */
  sorts: readonly string[];
  defaultSort: string;
  defaultOrder?: 'asc' | 'desc';
  defaultLimit?: number;
  maxLimit?: number;
  /** Allowed `fields=` names; omit to refuse `fields=` on this list. */
  fields?: readonly string[];
}

export function parseListQuery(query: Record<string, unknown>, options: ListQueryOptions): ListQuery {
  const details: ListQueryError['details'] = [];
  // A repeated or nested parameter (`?sort=a&sort=b`, `?page[x]=1`) arrives as
  // an array/object. It is ambiguous, so it is a 422 detail like an unknown
  // sort — never silently merged, stringified or clamped to a default page.
  for (const name of ['page', 'limit', 'perPage', 'sort', 'order', 'fields'] as const) {
    const value = query[name];
    if (value !== undefined && typeof value !== 'string' && typeof value !== 'number') {
      details.push({ path: name, code: 'repeated_parameter', message: `Query parameter "${name}" must be given once.` });
    }
  }
  const page = intOr(query.page, 1);
  const limit = Math.min(options.maxLimit ?? 200, intOr(query.limit ?? query.perPage, options.defaultLimit ?? 50));

  let sort = options.defaultSort;
  if (typeof query.sort === 'string' || typeof query.sort === 'number') {
    const raw = String(query.sort);
    // `-createdAt` / `+name` prefix form, as well as plain `sort=name&order=desc`.
    const name = raw.replace(/^[+-]/, '');
    if (!options.sorts.includes(name)) {
      details.push({ path: 'sort', code: 'unknown_sort', message: `Unknown sort "${raw}". Use one of: ${options.sorts.join(', ')}.` });
    } else {
      sort = name;
    }
  }
  let order: 'asc' | 'desc' = options.defaultOrder ?? 'asc';
  if (typeof query.sort === 'string' && query.sort.startsWith('-')) order = 'desc';
  if (typeof query.sort === 'string' && query.sort.startsWith('+')) order = 'asc';
  if (typeof query.order === 'string' || typeof query.order === 'number') {
    const raw = String(query.order).toLowerCase();
    if (raw === 'asc' || raw === 'desc') order = raw;
    else details.push({ path: 'order', code: 'unknown_order', message: `Unknown order "${String(query.order)}". Use asc or desc.` });
  }

  let fields: string[] | null = null;
  if (typeof query.fields === 'string' || typeof query.fields === 'number') {
    const wanted = String(query.fields).split(',').map((f) => f.trim()).filter(Boolean);
    if (!options.fields) {
      details.push({ path: 'fields', code: 'fields_unsupported', message: 'This list does not support fields=.' });
    } else if (wanted.length === 0 || wanted.length > 50) {
      details.push({ path: 'fields', code: 'invalid_fields', message: 'fields= needs 1-50 comma-separated field names.' });
    } else {
      const unknown = wanted.filter((f) => !options.fields!.includes(f));
      if (unknown.length > 0) {
        details.push({ path: 'fields', code: 'unknown_field', message: `Unknown field(s): ${unknown.join(', ')}. Use one of: ${options.fields.join(', ')}.` });
      } else {
        fields = [...new Set(['id', ...wanted])];
      }
    }
  }
  if (details.length > 0) throw new ListQueryError(details);
  return { page, limit, offset: (page - 1) * limit, sort, order, fields };
}

/** Keeps only the sparse fieldset (full record when `fields` is null). */
export function applyFields<T extends Record<string, unknown>>(items: T[], fields: string[] | null): Array<Partial<T>> {
  if (!fields) return items;
  return items.map((item) => {
    const out: Record<string, unknown> = {};
    for (const field of fields) if (field in item) out[field] = item[field];
    return out as Partial<T>;
  });
}

export const paginationMeta = (total: number, q: Pick<ListQuery, 'page' | 'limit'>) => ({
  total,
  page: q.page,
  limit: q.limit,
  totalPages: Math.max(1, Math.ceil(total / q.limit)),
});

/** Sends the 422 envelope for a ListQueryError; false when it is not one. */
export function sendListQueryError(res: Response, err: unknown): boolean {
  if (!(err instanceof ListQueryError)) return false;
  sendError(res, 422, 'VALIDATION_ERROR', err.message, err.details);
  return true;
}
