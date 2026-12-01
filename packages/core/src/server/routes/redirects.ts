import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getSiteDir } from '../config/paths.js';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import {
  createRedirect,
  deleteRedirect,
  listRedirects,
  RedirectError,
  updateRedirect,
} from '../services/content/redirect-service.js';

const CreateRedirectSchema = z.object({
  fromPath: z.string().trim().min(1).max(300),
  toUrl: z.string().trim().min(1).max(1000),
  statusCode: z.union([z.literal(301), z.literal(302)]).default(301),
});

const UpdateRedirectSchema = z.object({
  fromPath: z.string().trim().min(1).max(300).optional(),
  toUrl: z.string().trim().min(1).max(1000).optional(),
  statusCode: z.union([z.literal(301), z.literal(302)]).optional(),
});

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
}

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof RedirectError) {
    res.status(err.httpStatus).json({
      success: false,
      error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
    return;
  }
  next(err);
}

export function redirectsRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = await listRedirects(db);
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.post('/', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = CreateRedirectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid redirect payload.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const created = await createRedirect(db, parsed.data);
      publicRouteCache.invalidateAll();
      res.status(201).json({
        success: true,
        data: created,
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.patch('/:id', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = UpdateRedirectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid redirect update payload.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const updated = await updateRedirect(db, String(req.params.id), parsed.data);
      publicRouteCache.invalidateAll();
      res.status(200).json({
        success: true,
        data: updated,
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.delete('/:id', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      await deleteRedirect(db, String(req.params.id));
      publicRouteCache.invalidateAll();
      res.status(200).json({
        success: true,
        data: { deleted: true },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      handleError(err, res, next);
    }
  });

  return router;
}
