import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDbPath } from '../config/paths.js';
import { getDatabase } from '../db/client.js';
import { sendError, sendOk } from '../http/respond.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import {
  countRedirects,
  createRedirect,
  deleteRedirect,
  exportRedirectsCsv,
  importRedirectsCsv,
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

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof RedirectError) {
    sendError(res, err.httpStatus, err.code, err.message);
    return;
  }
  next(err);
}

export function redirectsRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
    const total = await countRedirects(db);
    const items = await listRedirects(db, { limit, offset: (page - 1) * limit });
    sendOk(res, { items }, 200, {
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  router.get('/export.csv', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="redirects.csv"');
    res.send(await exportRedirectsCsv(db));
  });

  // Body: { csv, dryRun? }. Dry run (the default) reports every row without writing anything.
  router.post('/import', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z.object({ csv: z.string().max(2_000_000), dryRun: z.boolean().default(true) }).safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Send { csv, dryRun }.');
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const report = await importRedirectsCsv(db, parsed.data.csv, parsed.data.dryRun);
      if (!parsed.data.dryRun) publicRouteCache.invalidateAll();
      sendOk(res, report);
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.post('/', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = CreateRedirectSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid redirect payload.', parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const created = await createRedirect(db, parsed.data);
      publicRouteCache.invalidateAll();
      sendOk(res, created, 201);
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.patch('/:id', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = UpdateRedirectSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid redirect update payload.', parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const updated = await updateRedirect(db, String(req.params.id), parsed.data);
      publicRouteCache.invalidateAll();
      sendOk(res, updated);
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.delete('/:id', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      await deleteRedirect(db, String(req.params.id));
      publicRouteCache.invalidateAll();
      sendOk(res, { deleted: true });
    } catch (err) {
      handleError(err, res, next);
    }
  });

  return router;
}
