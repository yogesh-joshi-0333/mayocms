/**
 * @module routes/no-code-routes.ts
 * @description Admin API for F13 no-code routes (/api/v1/routes). Needs `settings:manage`;
 * publishing a model also needs the model's read (or create) permission. Every change rebuilds the
 * public router (here and, with MAYO_SHARED_STATE=db, on the other servers).
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { sqlFor, getModel } from '../services/schema/model-service.js';
import {
  createNoCodeRoute,
  defaultTemplate,
  deleteNoCodeRoute,
  invalidateNoCodeRoutes,
  listNoCodeRoutes,
  listViews,
  modelsFor,
  ROUTE_ACTIONS,
  updateNoCodeRoute,
  type RouteAction,
} from '../services/routes/no-code-routes.js';
import { sendSchemaError } from './models.js';

const meta = () => ({ timestamp: new Date().toISOString(), version: '1.0.0' });

export function noCodeRoutesRouter(): Router {
  const router = Router();
  router.use(requirePermission('settings:manage'));
  const handle =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction): void => {
      fn(req, res).catch((err: unknown) => sendSchemaError(err, res, next));
    };
  const actor = (req: Request) => req.userSession!.user;

  /** GET /api/v1/routes: saved routes plus what the editor offers (views, readable models, roles). */
  router.get(
    '/',
    handle(async (req, res) => {
      const conn = getDatabase();
      res.json({
        success: true,
        data: {
          items: await listNoCodeRoutes(conn),
          views: listViews(),
          models: await modelsFor(conn, actor(req)),
          roles: (await sqlFor(conn).all('SELECT id FROM roles ORDER BY id')).map((r) => String(r.id)),
        },
        meta: meta(),
      });
    })
  );

  /** GET /api/v1/routes/default-template?action=show&model=product: the template used when no view is chosen. */
  router.get(
    '/default-template',
    handle(async (req, res) => {
      const action = String(req.query.action) as RouteAction;
      const model = typeof req.query.model === 'string' ? await getModel(getDatabase(), req.query.model) : null;
      res.json({ success: true, data: { template: ROUTE_ACTIONS.includes(action) ? defaultTemplate(action, model) : '' }, meta: meta() });
    })
  );

  router.post(
    '/',
    handle(async (req, res) => {
      const route = await createNoCodeRoute(getDatabase(), req.body, actor(req));
      await invalidateNoCodeRoutes();
      res.status(201).json({ success: true, data: route, meta: meta() });
    })
  );

  router.put(
    '/:id',
    handle(async (req, res) => {
      const route = await updateNoCodeRoute(getDatabase(), String(req.params.id), req.body, actor(req));
      await invalidateNoCodeRoutes();
      res.json({ success: true, data: route, meta: meta() });
    })
  );

  router.delete(
    '/:id',
    handle(async (req, res) => {
      if (!(await deleteNoCodeRoute(getDatabase(), String(req.params.id)))) {
        res.status(404).json({ success: false, error: { code: 'ROUTE_NOT_FOUND', message: 'Route not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      await invalidateNoCodeRoutes();
      res.json({ success: true, data: { deleted: true }, meta: meta() });
    })
  );

  return router;
}
