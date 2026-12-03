/**
 * @module routes/ai.ts
 * @description AI endpoints (/api/v1/ai): the generated site context (same data as the `mayo://context`
 * MCP resource, editor-level access) and the AI tool registry (`/tools`, `/tools/:name`).
 */

import { join } from 'node:path';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { getSiteDir } from '../config/paths.js';
import { requireAuth } from '../middleware/auth.js';
import { buildSiteContext, scheduleAgentsRefresh, siteContextMarkdown } from '../services/ai/site-context.js';
import { UNTRUSTED_NOTICE } from '../services/ai/untrusted.js';
import { describeTool, getTool, listTools, runTool, ToolError } from '../services/ai/tool-registry.js';
import '../services/ai/builtin-tools.js';
import { canViewWholeSite, toolContext } from './mcp.js';

const meta = () => ({ timestamp: new Date().toISOString(), version: '1.0.0' });

export function sendError(res: Response, err: unknown): void {
  if (err instanceof ToolError) {
    res.status(err.httpStatus).json({ success: false, error: { code: err.code, message: err.message, httpStatus: err.httpStatus }, meta: meta() });
    return;
  }
  throw err;
}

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

  /** GET /api/v1/ai/tools: every tool with its schemas, kind and required permission. */
  router.get('/tools', requireAuth(), (_req: Request, res: Response) => {
    res.json({ success: true, data: { items: listTools().map(describeTool) }, meta: meta() });
  });

  /** POST /api/v1/ai/tools/:name with the tool input as the JSON body. */
  router.post('/tools/:name', requireAuth(), async (req: Request, res: Response) => {
    try {
      const name = String(req.params.name);
      const data = await runTool(toolContext(req, 'rest'), name, req.body ?? {});
      const untrusted = getTool(name)?.siteContent ? { untrustedContent: true, notice: UNTRUSTED_NOTICE } : {};
      res.json({ success: true, data, meta: { ...meta(), ...untrusted } });
    } catch (err) {
      sendError(res, err);
    }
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
