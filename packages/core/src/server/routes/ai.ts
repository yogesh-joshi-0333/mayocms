/**
 * @module routes/ai.ts
 * @description AI endpoints (/api/v1/ai): the generated site context, the same data as the
 * `mayo://context` MCP resource. Editor-level access, like the resource.
 */

import { join } from 'node:path';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { getSiteDir } from '../config/paths.js';
import { requireAuth } from '../middleware/auth.js';
import { buildSiteContext, scheduleAgentsRefresh, siteContextMarkdown } from '../services/ai/site-context.js';
import { canViewWholeSite } from './mcp.js';

const dbPath = () => process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');

export function aiRouter(): Router {
  const router = Router();

  router.get('/context', requireAuth(), async (req: Request, res: Response) => {
    if (!canViewWholeSite(req)) {
      res.status(403).json({
        success: false,
        error: { code: 'AUTH_FORBIDDEN', message: 'Editor access required.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }
    const ctx = await buildSiteContext(getDatabase(dbPath()), getSiteDir());
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.format === 'markdown') {
      res.type('text/markdown; charset=utf-8').send(siteContextMarkdown(ctx));
      return;
    }
    res.json({ success: true, data: ctx, meta: { timestamp: new Date().toISOString(), version: '1.0.0' } });
  });

  return router;
}

/** After a successful write to models, post types, plugins or themes, refresh a generated AGENTS.md. */
export function refreshAgentsAfterChange(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.on('finish', () => {
        if (res.statusCode < 400) scheduleAgentsRefresh(() => getDatabase(dbPath()), getSiteDir());
      });
    }
    next();
  };
}
