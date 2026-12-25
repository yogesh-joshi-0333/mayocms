/**
 * @module routes/models.ts
 * @description Auto REST API for Model Builder records (/api/v1/models/:model). Every request is
 * checked against the model's `model:<slug>:<action>` permission; reads are public only when the
 * model has `publicRead`. Anonymous requests are rate limited. CSRF: the global origin guard on /api/v1.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { getEnvConfig } from '../config/env.js';
import { optionalAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { SchemaError } from '../services/schema/schema-service.js';
import {
  canAccessModel,
  createRecord,
  deleteRecord,
  getModel,
  getRecord,
  listModels,
  listRecords,
  modelPermission,
  publishedOnlyFor,
  RESERVED_QUERY,
  updateRecord,
  type ModelAction,
  type ModelDefinition,
} from '../services/schema/model-service.js';
import { API_VERSION } from '../http/api-version.js';

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

export function sendSchemaError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof SchemaError) {
    res.status(err.httpStatus).json({
      success: false,
      error: { code: err.code, message: err.message, httpStatus: err.httpStatus, ...(err.details ? { details: err.details } : {}) },
      meta: meta(),
    });
    return;
  }
  next(err);
}

function deny(req: Request, res: Response, permission: string): void {
  const status = req.userSession ? 403 : 401;
  res.status(status).json({
    success: false,
    error: {
      code: status === 401 ? 'AUTH_UNAUTHORIZED' : 'AUTH_FORBIDDEN',
      message: status === 401 ? 'Authentication required. Please sign in.' : `Insufficient permissions. Required: ${permission}`,
      httpStatus: status,
    },
    meta: meta(),
  });
}

/** Loads the model and checks the caller may do `action`; sends 404/401/403 and returns null otherwise. */
async function authorize(req: Request, res: Response, action: ModelAction): Promise<ModelDefinition | null> {
  const model = await getModel(getDatabase(), String(req.params.model));
  if (!model) {
    res.status(404).json({ success: false, error: { code: 'MODEL_NOT_FOUND', message: 'Model not found.', httpStatus: 404 }, meta: meta() });
    return null;
  }
  if (!canAccessModel(model, req.userSession?.user, action)) {
    deny(req, res, modelPermission(model.slug, action));
    return null;
  }
  return model;
}

export function modelsRouter(): Router {
  const router = Router();
  const anonLimiter = createRateLimiter({ name: 'models-api', max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 });
  router.use(optionalAuth());
  router.use((req: Request, res: Response, next: NextFunction) => (req.userSession ? next() : anonLimiter(req, res, next)));

  const handle =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction): void => {
      fn(req, res).catch((err: unknown) => sendSchemaError(err, res, next));
    };

  /** GET /api/v1/models: models the caller can read, with their fields (drives the admin data screens). */
  router.get(
    '/',
    handle(async (req, res) => {
      const user = req.userSession?.user;
      const items = (await listModels(getDatabase())).filter((m) => canAccessModel(m, user, 'read'));
      res.json({
        success: true,
        data: {
          items: items.map((m) => ({
            ...m,
            can: {
              create: canAccessModel(m, user, 'create'),
              update: canAccessModel(m, user, 'update'),
              delete: canAccessModel(m, user, 'delete'),
              publish: canAccessModel(m, user, 'publish'),
            },
          })),
        },
        meta: meta(),
      });
    })
  );

  router.get(
    '/:model',
    handle(async (req, res) => {
      const model = await authorize(req, res, 'read');
      if (!model) return;
      const filters: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.query)) {
        if (!RESERVED_QUERY.has(key) && typeof value === 'string') filters[key] = value;
      }
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
      const result = await listRecords(getDatabase(), model.slug, {
        page: Number.parseInt(str(req.query.page) ?? '1', 10),
        limit: Number.parseInt(str(req.query.limit) ?? '20', 10),
        search: str(req.query.search),
        sort: str(req.query.sort),
        filters,
        publishedOnly: publishedOnlyFor(model, req.userSession?.user),
        actor: req.userSession?.user ?? null,
      });
      res.json({
        success: true,
        data: {
          items: result.items,
          pagination: { total: result.total, page: result.page, limit: result.limit, totalPages: Math.max(1, Math.ceil(result.total / result.limit)) },
        },
        meta: meta(),
      });
    })
  );

  router.get(
    '/:model/:id',
    handle(async (req, res) => {
      const model = await authorize(req, res, 'read');
      if (!model) return;
      const record = await getRecord(getDatabase(), model.slug, String(req.params.id), {
        withRelated: req.query.include === 'related',
        actor: req.userSession?.user ?? null,
        publishedOnly: publishedOnlyFor(model, req.userSession?.user),
      });
      if (!record) {
        res.status(404).json({ success: false, error: { code: 'RECORD_NOT_FOUND', message: 'Record not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      res.json({ success: true, data: record, meta: meta() });
    })
  );

  router.post(
    '/:model',
    handle(async (req, res) => {
      const model = await authorize(req, res, 'create');
      if (!model) return;
      const canPublish = canAccessModel(model, req.userSession?.user, 'publish');
      res.status(201).json({ success: true, data: await createRecord(getDatabase(), model.slug, req.body, { canPublish, actor: req.userSession?.user ?? null }), meta: meta() });
    })
  );

  const update = handle(async (req, res) => {
    const model = await authorize(req, res, 'update');
    if (!model) return;
    const record = await updateRecord(getDatabase(), model.slug, String(req.params.id), req.body, {
      canPublish: canAccessModel(model, req.userSession?.user, 'publish'),
      actor: req.userSession?.user ?? null,
    });
    if (!record) {
      res.status(404).json({ success: false, error: { code: 'RECORD_NOT_FOUND', message: 'Record not found.', httpStatus: 404 }, meta: meta() });
      return;
    }
    res.json({ success: true, data: record, meta: meta() });
  });
  router.patch('/:model/:id', update);
  router.put('/:model/:id', update);

  router.delete(
    '/:model/:id',
    handle(async (req, res) => {
      const model = await authorize(req, res, 'delete');
      if (!model) return;
      if (!(await deleteRecord(getDatabase(), model.slug, String(req.params.id), { actor: req.userSession?.user ?? null }))) {
        res.status(404).json({ success: false, error: { code: 'RECORD_NOT_FOUND', message: 'Record not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      res.json({ success: true, data: { deleted: true }, meta: meta() });
    })
  );

  return router;
}
