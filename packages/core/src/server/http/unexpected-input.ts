/**
 * @module http/unexpected-input.ts
 * @description Refuse input a route does not declare instead of silently ignoring it: an unknown
 * or repeated query parameter, unknown body fields, or a body on a no-input route. A mistyped
 * field name must not look like success while the route does something else.
 */

import type { Request } from 'express';

export interface InputIssue {
  path: string;
  message: string;
}

export interface UnexpectedInputOptions {
  /** Query parameters the route reads (each at most once, plain string). Default: none. */
  query?: string[];
  /** Body fields the route reads, or 'none' when it takes no body. Omit to skip the body check. */
  bodyKeys?: string[] | 'none';
}

/** Issues for every undeclared/repeated query value and undeclared body field; empty = clean. */
export function unexpectedInput(req: Request, options: UnexpectedInputOptions = {}): InputIssue[] {
  const issues: InputIssue[] = [];
  const allowedQuery = new Set(options.query ?? []);
  for (const [key, value] of Object.entries(req.query)) {
    if (!allowedQuery.has(key)) {
      issues.push({ path: key, message: `Unknown query parameter "${key}".` });
    } else if (typeof value !== 'string') {
      issues.push({ path: key, message: `Query parameter "${key}" must be given once.` });
    }
  }
  if (options.bodyKeys === 'none') {
    const body: unknown = req.body;
    const hasBody =
      body !== undefined &&
      body !== null &&
      !(typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0);
    if (hasBody) issues.push({ path: 'body', message: 'This route takes no request body.' });
  } else if (options.bodyKeys) {
    const body: unknown = req.body;
    if (body !== undefined && body !== null && typeof body === 'object' && !Array.isArray(body)) {
      const allowed = new Set(options.bodyKeys);
      for (const key of Object.keys(body)) {
        if (!allowed.has(key)) issues.push({ path: key, message: `Unknown field "${key}".` });
      }
    }
  }
  return issues;
}
