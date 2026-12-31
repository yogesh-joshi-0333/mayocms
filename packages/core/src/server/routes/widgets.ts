/**
 * @module routes/widgets.ts
 * @description Widget areas API (/api/v1/widgets): read the sidebar/footer
 * widget lists, replace them whole (settings:manage). No raw-HTML widget.
 */

import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { getWidgetAreas, setWidgetAreas, validateWidgets } from '../services/content/widgets.js';

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
}

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

export function widgetsRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('posts:read'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.status(200).json({ success: true, data: { areas: await getWidgetAreas(db) }, meta: meta() });
  });

  router.put('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const parsed = validateWidgets(req.body?.areas ?? req.body);
    if (!parsed.valid) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: parsed.message, httpStatus: 400 },
        meta: meta(),
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    await setWidgetAreas(db, parsed.areas);
    publicRouteCache.invalidateAll();
    res.status(200).json({ success: true, data: { areas: parsed.areas }, meta: meta() });
  });

  return router;
}
