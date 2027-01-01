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
  canSeePrivateFields,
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
import { setPaginationLinks } from '../http/respond.js';

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

export { etagMatches, etagOf } from '../http/etag.js';
import { etagMatches, etagOf } from '../http/etag.js';

const fieldsParam = (req: Request): string[] | undefined => {
  const raw = req.query.fields;
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  return raw.split(',').map((v) => v.trim()).filter(Boolean);
};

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
      const data = {
          items: items.map((m) => ({
            ...m,
            fields: canSeePrivateFields(m, { actor: user ?? null }) ? m.fields : m.fields.filter((f) => f.access !== 'private'),
            can: {
              create: canAccessModel(m, user, 'create'),
              update: canAccessModel(m, user, 'update'),
              delete: canAccessModel(m, user, 'delete'),
              publish: canAccessModel(m, user, 'publish'),
            },
          })),
        };
      const etag = etagOf(data);
      res.set('ETag', etag);
      if (etagMatches(req.header('if-none-match'), etag)) { res.status(304).end(); return; }
      res.json({ success: true, data, meta: meta() });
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
        fields: fieldsParam(req),
        ...(typeof req.query.cursor === 'string' ? { cursor: req.query.cursor } : {}),
      });
      const data = {
        items: result.items,
        pagination: { total: result.total, page: result.page, limit: result.limit, totalPages: Math.max(1, Math.ceil(result.total / result.limit)), nextCursor: result.nextCursor },
      };
      if (result.nextCursor) {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(req.query)) if (typeof v === 'string' && k !== 'cursor' && k !== 'page') params.set(k, v);
        params.set('cursor', result.nextCursor);
        res.set('Link', `<${req.baseUrl}${req.path}?${params.toString()}>; rel="next"`);
      } else if (req.query.cursor === undefined) {
        setPaginationLinks(req, res, data.pagination);
      }
      const etag = etagOf(data);
      res.set('ETag', etag);
      if (etagMatches(req.header('if-none-match'), etag)) { res.status(304).end(); return; }
      res.json({ success: true, data, meta: { ...meta(), pagination: data.pagination } });
    })
  );

  router.get(
    '/:model/:id',
    handle(async (req, res) => {
      const model = await authorize(req, res, 'read');
      if (!model) return;
      const fields = fieldsParam(req);
      // Include depth is capped at one level (task 151): only `related`
      // exists, and a deeper or unknown include is refused, not ignored.
      if (req.query.include !== undefined && req.query.include !== 'related') {
        res.status(422).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'include only accepts "related" (one level deep).',
            details: [{ path: 'include', message: `Unknown include "${String(req.query.include).slice(0, 100)}". Use include=related, or leave it out.` }],
            httpStatus: 422,
          },
          meta: meta(),
        });
        return;
      }
      const withRelated = req.query.include === 'related';
      const record = await getRecord(getDatabase(), model.slug, String(req.params.id), {
        withRelated,
        actor: req.userSession?.user ?? null,
        publishedOnly: publishedOnlyFor(model, req.userSession?.user),
        fields,
      });
      if (!record) {
        res.status(404).json({ success: false, error: { code: 'RECORD_NOT_FOUND', message: 'Record not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      // The ETag identifies the full record version, whatever fields=/include= shaped the
      // body, so an ETag from any single-record read passes If-Match on a later write.
      const canonical =
        fields || withRelated
          ? await getRecord(getDatabase(), model.slug, String(req.params.id), {
              actor: req.userSession?.user ?? null,
              publishedOnly: publishedOnlyFor(model, req.userSession?.user),
            })
          : record;
      const etag = etagOf(canonical ?? record);
      res.set('ETag', etag);
      if (etagMatches(req.header('if-none-match'), etag)) { res.status(304).end(); return; }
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
      ifMatch: req.header('if-match'),
    });
    if (!record) {
      res.status(404).json({ success: false, error: { code: 'RECORD_NOT_FOUND', message: 'Record not found.', httpStatus: 404 }, meta: meta() });
      return;
    }
    res.set('ETag', etagOf(record));
    res.json({ success: true, data: record, meta: meta() });
  });
  router.patch('/:model/:id', update);
  router.put('/:model/:id', update);

  router.delete(
    '/:model/:id',
    handle(async (req, res) => {
      const model = await authorize(req, res, 'delete');
      if (!model) return;
      if (!(await deleteRecord(getDatabase(), model.slug, String(req.params.id), { actor: req.userSession?.user ?? null, ifMatch: req.header('if-match') }))) {
        res.status(404).json({ success: false, error: { code: 'RECORD_NOT_FOUND', message: 'Record not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      res.json({ success: true, data: { deleted: true }, meta: meta() });
    })
  );

  /**
   * POST /api/v1/models/:model/batch: up to 100 create/update/delete operations in one call.
   * Each operation is permission-checked and reported on its own; one failure does not stop the rest.
   * Update/delete operations may carry `ifMatch` (the record ETag they read).
   */
  router.post(
    '/:model/batch',
    handle(async (req, res) => {
      const model = await getModel(getDatabase(), String(req.params.model));
      if (!model) {
        res.status(404).json({ success: false, error: { code: 'MODEL_NOT_FOUND', message: 'Model not found.', httpStatus: 404 }, meta: meta() });
        return;
      }
      const operations = (req.body as { operations?: unknown } | null)?.operations;
      if (!Array.isArray(operations) || operations.length === 0 || operations.length > 100) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Send { operations: [...] } with 1 to 100 operations.', httpStatus: 400 },
          meta: meta(),
        });
        return;
      }
      const user = req.userSession?.user;
      const canPublish = canAccessModel(model, user, 'publish');
      const results: unknown[] = [];
      for (const raw of operations) {
        const op = (raw ?? {}) as { op?: unknown; id?: unknown; data?: unknown; ifMatch?: unknown };
        try {
          if (op.op !== 'create' && op.op !== 'update' && op.op !== 'delete') {
            throw new SchemaError('VALIDATION_ERROR', 'Each operation needs op: "create", "update" or "delete".', 400);
          }
          if (!canAccessModel(model, user, op.op)) {
            throw new SchemaError(user ? 'AUTH_FORBIDDEN' : 'AUTH_UNAUTHORIZED', `Insufficient permissions. Required: ${modelPermission(model.slug, op.op)}`, user ? 403 : 401);
          }
          // Per-operation If-Match (task 141): the ETag the caller read for
          // this record; a stale one fails this operation with 412 only.
          if (op.ifMatch !== undefined && typeof op.ifMatch !== 'string') {
            throw new SchemaError('VALIDATION_ERROR', 'ifMatch must be the ETag string from reading the record.', 400);
          }
          const ifMatch = typeof op.ifMatch === 'string' ? op.ifMatch : undefined;
          if (op.op === 'create') {
            results.push({ ok: true, data: await createRecord(getDatabase(), model.slug, op.data, { canPublish, actor: user ?? null }) });
          } else {
            if (typeof op.id !== 'string' || !op.id) throw new SchemaError('VALIDATION_ERROR', 'This operation needs the record id.', 400);
            if (op.op === 'update') {
              const record = await updateRecord(getDatabase(), model.slug, op.id, op.data, { canPublish, actor: user ?? null, ifMatch });
              if (!record) throw new SchemaError('RECORD_NOT_FOUND', 'Record not found.', 404);
              results.push({ ok: true, data: record });
            } else {
              if (!(await deleteRecord(getDatabase(), model.slug, op.id, { actor: user ?? null, ifMatch }))) {
                throw new SchemaError('RECORD_NOT_FOUND', 'Record not found.', 404);
              }
              results.push({ ok: true, data: { deleted: true, id: op.id } });
            }
          }
        } catch (err) {
          if (err instanceof SchemaError) {
            results.push({ ok: false, error: { code: err.code, message: err.message, httpStatus: err.httpStatus, ...(err.details ? { details: err.details } : {}) } });
          } else {
            results.push({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'This operation failed.', httpStatus: 500 } });
          }
        }
      }
      res.json({ success: true, data: { results }, meta: meta() });
    })
  );

  return router;
}
