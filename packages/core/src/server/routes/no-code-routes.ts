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
import { listAllRoutes } from '../services/routes/route-table.js';
import { sendSchemaError } from './models.js';
import { listRouteActions } from '../services/plugins/route-actions.js';
import { routePluginFiles, zipFolder } from '../services/starters/starter-files.js';
import { API_VERSION } from '../http/api-version.js';
import { answerNotModified, etagOf, etagStrongMatches } from '../http/etag.js';

import { refuseUnexpectedInput, sendError } from '../http/respond.js';
import { SchemaError } from '../services/schema/schema-service.js';

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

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
      if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
      const conn = getDatabase();
      const data = {
        items: await listNoCodeRoutes(conn),
        views: listViews(),
        models: await modelsFor(conn, actor(req)),
        roles: (await sqlFor(conn).all('SELECT id FROM roles ORDER BY id')).map((r) => String(r.id)),
        pluginActions: listRouteActions(),
      };
      res.setHeader('Cache-Control', 'private, no-cache');
      if (answerNotModified(req, res, data)) return;
      res.json({ success: true, data, meta: meta() });
    })
  );

  /** GET /api/v1/routes/table: every route (core, developer, no-code, plugin) in serving order, with conflicts. */
  router.get(
    '/table',
    handle(async (req, res) => {
      if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
      const table = await listAllRoutes({ conn: getDatabase() });
      res.setHeader('Cache-Control', 'private, no-cache');
      if (answerNotModified(req, res, table)) return;
      res.json({ success: true, data: table, meta: meta() });
    })
  );

  /** GET /api/v1/routes/default-template?action=show&model=product: the template used when no view is chosen. */
  router.get(
    '/default-template',
    handle(async (req, res) => {
      if (refuseUnexpectedInput(req, res, { body: null, query: ['action', 'model'] })) return;
      const action = req.query.action;
      if (typeof action !== 'string' || !(ROUTE_ACTIONS as readonly string[]).includes(action)) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid template query.', [
          { path: 'action', message: `Query parameter 'action' must be one of: ${ROUTE_ACTIONS.join(', ')}.` },
        ]);
        return;
      }
      let model = null;
      if (typeof req.query.model === 'string') {
        model = await getModel(getDatabase(), req.query.model);
        if (!model) throw new SchemaError('MODEL_NOT_FOUND', `Model '${req.query.model}' not found.`, 404);
      }
      res.setHeader('Cache-Control', 'private, no-cache');
      res.json({ success: true, data: { template: defaultTemplate(action as RouteAction, model) }, meta: meta() });
    })
  );

  /** GET /api/v1/routes/:id/plugin.zip: "custom code" plugin skeleton for this route (never runs anything). */
  router.get(
    '/:id/plugin.zip',
    handle(async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
      const route = (await listNoCodeRoutes(getDatabase())).find((r) => r.id === String(req.params.id));
      if (!route) {
        res.status(404).json({ success: false, error: { code: 'ROUTE_NOT_FOUND', message: 'Route not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      const slug = `route-${route.path.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 40).replace(/-+$/, '');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
      res.send(zipFolder(slug, routePluginFiles(slug, route)));
    })
  );

  /** GET /api/v1/routes/:id: one saved route, with an ETag for If-Match writes. */
  router.get(
    '/:id',
    handle(async (req, res) => {
      const route = (await listNoCodeRoutes(getDatabase())).find((r) => r.id === String(req.params.id));
      if (!route) {
        res.status(404).json({ success: false, error: { code: 'ROUTE_NOT_FOUND', message: 'Route not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      if (answerNotModified(req, res, route)) return;
      res.json({ success: true, data: route, meta: meta() });
    })
  );

  /** With an If-Match header, the route must still be the version the caller read; answers 404/412 and returns false otherwise. */
  async function ifMatchRoute(req: Request, res: Response): Promise<boolean> {
    const header = req.header('if-match');
    if (!header) return true;
    const route = (await listNoCodeRoutes(getDatabase())).find((r) => r.id === String(req.params.id));
    if (!route) {
      res.status(404).json({ success: false, error: { code: 'ROUTE_NOT_FOUND', message: 'Route not found.', httpStatus: 404 }, meta: meta() });
      return false;
    }
    if (!etagStrongMatches(header, etagOf(route))) {
      res.status(412).json({
        success: false,
        error: { code: 'PRECONDITION_FAILED', message: 'This route changed since you read it. Read it again and retry.', httpStatus: 412 },
        meta: meta(),
      });
      return false;
    }
    return true;
  }

  router.post(
    '/',
    handle(async (req, res) => {
      if (refuseUnexpectedInput(req, res, { body: req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? Object.keys(req.body) : [], query: [] })) return;
      const route = await createNoCodeRoute(getDatabase(), req.body, actor(req));
      await invalidateNoCodeRoutes();
      res.status(201).json({ success: true, data: route, meta: meta() });
    })
  );

  router.put(
    '/:id',
    handle(async (req, res) => {
      if (!(await ifMatchRoute(req, res))) return;
      if (refuseUnexpectedInput(req, res, { body: req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? Object.keys(req.body) : [], query: [] })) return;
      const route = await updateNoCodeRoute(getDatabase(), String(req.params.id), req.body, actor(req));
      await invalidateNoCodeRoutes();
      res.json({ success: true, data: route, meta: meta() });
    })
  );

  router.delete(
    '/:id',
    handle(async (req, res) => {
      if (!(await ifMatchRoute(req, res))) return;
      if (refuseUnexpectedInput(req, res, { body: null, query: [] })) return;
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
