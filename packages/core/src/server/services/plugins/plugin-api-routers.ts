/**
 * @module services/plugins/plugin-api-routers.ts
 * @description The mounted REST routers of running plugins (`/api/v1/<slug>/...`).
 * Kept here, not in the plugins route, so that every path that switches a plugin
 * off — toggle, upload, rollback, delete, a marketplace update, a revocation —
 * unmounts its routes through the loader, instead of leaving a stale router
 * answering 503 for a plugin that is no longer running.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';

const mounted = new Map<string, Router>();

function normalise(prefix: string): string {
  const withSlash = prefix.startsWith('/') ? prefix : `/${prefix}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash;
}

export function mountPluginApiRouter(prefix: string, router: Router): void {
  mounted.set(normalise(prefix), router);
}

export function unmountPluginApiPrefix(prefix: string): void {
  mounted.delete(normalise(prefix));
}

/** Dispatches `/api/v1/<slug>/...` to the running plugin that mounted that prefix. */
export function dynamicPluginApiDispatcher(): Router {
  const dispatcher = Router();
  dispatcher.use((req: Request, res: Response, next: NextFunction) => {
    // Longest prefix first, so a nested prefix wins over its parent.
    const entries = [...mounted.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [prefix, subRouter] of entries) {
      if (req.path === prefix || req.path.startsWith(`${prefix}/`)) {
        const origUrl = req.url;
        req.url = req.url.slice(prefix.length) || '/';
        subRouter(req, res, (err?: unknown) => {
          req.url = origUrl;
          next(err);
        });
        return;
      }
    }
    next();
  });
  return dispatcher;
}
