/**
 * @module middleware/api-etag.ts
 * @description ETag/304 for JSON API answers (task 122). A `GET` (or `HEAD`) under `/api/v1` or
 * `/wp-json` that answers `200` with JSON gets a weak ETag over the exact body; a caller sending
 * it back as `If-None-Match` gets `304` and no body. Admin screens and API clients re-read the
 * same lists often, so this saves the transfer without ever serving a stale copy: the answer is
 * still built fresh every time, only the body is dropped when it is unchanged.
 *
 * Safety: only `res.json` answers are touched (downloads, streams and exports keep their own
 * headers), only status 200, and never when the route already set an ETag or `no-store`.
 * `Cache-Control: private, no-cache` is set when the route set none — private because most API
 * answers are per-user, no-cache because the copy must be revalidated before reuse.
 */

import type { NextFunction, Request, Response } from 'express';
import { etagFor, ifNoneMatchHits } from '../services/cache/conditional.js';

export function apiEtagMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !/^\/(?:api\/v1|wp-json)(?:\/|$)/.test(req.path)) {
      next();
      return;
    }
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.statusCode !== 200 || String(res.getHeader('cache-control') ?? '').toLowerCase().includes('no-store')) {
        return originalJson(body);
      }
      if (res.getHeader('etag')) {
        // The route set its own validator (settings, single post): keep it, just make the
        // answer revalidatable instead of uncacheable-by-default.
        if (!res.getHeader('cache-control')) res.setHeader('Cache-Control', 'private, no-cache');
        return originalJson(body);
      }
      let text: string;
      try {
        text = JSON.stringify(body) ?? 'null';
      } catch {
        return originalJson(body);
      }
      const etag = etagFor(text);
      res.setHeader('ETag', etag);
      if (!res.getHeader('cache-control')) res.setHeader('Cache-Control', 'private, no-cache');
      if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
        res.status(304).end();
        return res;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(text);
      return res;
    }) as typeof res.json;
    next();
  };
}
