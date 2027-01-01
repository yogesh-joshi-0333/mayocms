/**
 * @module routes/schema.ts
 * @description REST API for managing Custom Post Types and Custom Field Definitions (/api/v1/schema).
 *
 * Related: TASK-302, FR-CPT-001, FR-CPT-002
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { eq } from 'drizzle-orm';
import { execGet } from '../db/async-adapter.js';
import { customFieldDefinitions, customPostTypes } from '../db/schema.js';
import { postTypeOwner } from '../services/plugins/plugin-content.js';
import { requirePermission } from '../middleware/auth.js';
import {
  addCustomField,
  deleteCustomField,
  deletePostType,
  getPostTypeBySlug,
  listPostTypes,
  registerPostType,
  reorderCustomFields,
  SchemaError,
  updateCustomField,
  updatePostType,
} from '../services/schema/schema-service.js';
import { getSiteDir } from '../config/paths.js';
import {
  countModelChanges,
  countRows,
  createModel,
  deleteModel,
  getModel,
  listModelChanges,
  listModelSnapshots,
  listModels,
  planModelUpdate,
  rollbackModelChange,
  updateModel,
} from '../services/schema/model-service.js';
import { sendSchemaError } from './models.js';
import { API_VERSION } from '../http/api-version.js';
import { answerNotModified, ifMatchFailed } from '../http/etag.js';
import { sendPagedItems, setPaginationLinks } from '../http/respond.js';

const CreatePostTypeSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9-]+$/, 'Slug must be lowercase letters, numbers, and hyphens only'),
  singularName: z.string().trim().min(1).max(60),
  pluralName: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).optional(),
  icon: z.string().trim().max(40).optional(),
  hasArchive: z.boolean().optional(),
  menuPosition: z.number().int().min(1).max(1000).optional(),
  supportsEditor: z.boolean().optional(),
  supportsThumbnail: z.boolean().optional(),
  supportsExcerpt: z.boolean().optional(),
  supportsCustomFields: z.boolean().optional(),
});

const CreateFieldSchema = z.object({
  fieldKey: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'Field key must start with a letter (camelCase or snake_case)'),
  fieldLabel: z.string().trim().min(1).max(80),
  fieldType: z.enum(['text', 'textarea', 'number', 'boolean', 'date', 'image', 'select', 'multiselect', 'relation', 'media', 'repeater', 'json']),
  isRequired: z.boolean().optional(),
  options: z.array(z.string().trim().min(1)).optional(),
  defaultValue: z.string().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

const UpdatePostTypeSchema = CreatePostTypeSchema.omit({ slug: true })
  .extend({ description: z.string().trim().max(300).nullable().optional() })
  .partial()
  .strict();

const UpdateFieldSchema = z
  .object({
    fieldLabel: z.string().trim().min(1).max(80),
    isRequired: z.boolean(),
    options: z.array(z.string().trim().min(1)),
    defaultValue: z.string().nullable(),
  })
  .partial()
  .strict();

const ReorderFieldsSchema = z.object({ fieldIds: z.array(z.string().min(1)).max(500) });

function validationError(res: Response, message: string, issues: z.core.$ZodIssue[]): void {
  res.status(400).json({
    success: false,
    error: {
      code: 'VALIDATION_ERROR',
      message,
      details: issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      httpStatus: 400,
    },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

function handleSchemaError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof SchemaError) {
    res.status(err.httpStatus).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        httpStatus: err.httpStatus,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  next(err);
}


/**
 * Post types a plugin created (plugin.json content) change only through the plugin, like
 * code-owned models: refuse admin edits and deletes of the type and its fields.
 */
function refusePluginOwned(kind: 'postType' | 'field'): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    void (async () => {
      const { db } = getDatabase(getDbPath());
      let typeId: string | null = kind === 'postType' ? String(req.params.id) : null;
      if (kind === 'field') {
        const field = await execGet(db.select({ postTypeId: customFieldDefinitions.postTypeId }).from(customFieldDefinitions).where(eq(customFieldDefinitions.id, String(req.params.fieldId))));
        typeId = field?.postTypeId ?? null;
      }
      const type = typeId ? await execGet(db.select({ slug: customPostTypes.slug }).from(customPostTypes).where(eq(customPostTypes.id, typeId))) : undefined;
      const owner = type ? await postTypeOwner(db, type.slug) : null;
      if (owner) {
        res.status(409).json({
          success: false,
          error: { code: 'PLUGIN_OWNED', message: `The post type "${type!.slug}" belongs to the plugin "${owner}". Change it by updating the plugin.`, httpStatus: 409 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      next();
    })().catch(next);
  };
}

export function schemaRouter(): Router {
  const router = Router();

  /**
   * GET /api/v1/schema/post-types
   */
  router.get('/post-types', requirePermission('posts:read'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const items = await listPostTypes(db);

      sendPagedItems(req, res, items, { defaultLimit: 500 });
    } catch (err) {
      next(err);
    }
  });

  /**
   * GET /api/v1/schema/post-types/:slug
   */
  router.get('/post-types/:slug', requirePermission('posts:read'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const cpt = await getPostTypeBySlug(db, String(req.params.slug));
      if (!cpt) {
        res.status(404).json({
          success: false,
          error: {
            code: 'POST_TYPE_NOT_FOUND',
            message: `Post type '${String(req.params.slug)}' not found.`,
            httpStatus: 404,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: { postType: cpt },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * POST /api/v1/schema/post-types
   */
  router.post(
    '/post-types',
    requirePermission('schema:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = CreatePostTypeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: plainValidationMessage(parsed.error.issues, 'Invalid post type definition.'),
            details: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const postType = await registerPostType(db, parsed.data);
        res.status(201).json({
          success: true,
          data: { postType },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleSchemaError(err, res, next);
      }
    }
  );

  /**
   * DELETE /api/v1/schema/post-types/:id
   */
  router.delete(
    '/post-types/:id',
    requirePermission('schema:manage'),
    refusePluginOwned('postType'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const id = String(req.params.id);
        await deletePostType(db, id);
        res.status(200).json({
          success: true,
          data: { deletedId: id },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleSchemaError(err, res, next);
      }
    }
  );

  /**
   * PATCH /api/v1/schema/post-types/:id: edit names, description, archive and supports flags.
   */
  router.patch('/post-types/:id', requirePermission('schema:manage'), refusePluginOwned('postType'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = UpdatePostTypeSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, 'Invalid post type update.', parsed.error.issues);
    try {
      const { db } = getDatabase(getDbPath());
      const postType = await updatePostType(db, String(req.params.id), parsed.data);
      res.status(200).json({ success: true, data: { postType }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleSchemaError(err, res, next);
    }
  });

  /**
   * PUT /api/v1/schema/post-types/:id/field-order  { fieldIds: [...] }
   */
  router.put('/post-types/:id/field-order', requirePermission('schema:manage'), refusePluginOwned('postType'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = ReorderFieldsSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, 'Invalid field order.', parsed.error.issues);
    try {
      const { db } = getDatabase(getDbPath());
      await reorderCustomFields(db, String(req.params.id), parsed.data.fieldIds);
      res.status(200).json({ success: true, data: { fieldIds: parsed.data.fieldIds }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleSchemaError(err, res, next);
    }
  });

  /**
   * PATCH /api/v1/schema/fields/:fieldId: edit label, required, options, default.
   */
  router.patch('/fields/:fieldId', requirePermission('schema:manage'), refusePluginOwned('field'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = UpdateFieldSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, 'Invalid custom field update.', parsed.error.issues);
    try {
      const { db } = getDatabase(getDbPath());
      const field = await updateCustomField(db, String(req.params.fieldId), parsed.data);
      res.status(200).json({ success: true, data: { field }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      handleSchemaError(err, res, next);
    }
  });

  /**
   * POST /api/v1/schema/post-types/:id/fields
   */
  router.post(
    '/post-types/:id/fields',
    requirePermission('schema:manage'),
    refusePluginOwned('postType'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = CreateFieldSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: plainValidationMessage(parsed.error.issues, 'Invalid custom field definition.'),
            details: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const field = await addCustomField(db, String(req.params.id), parsed.data);
        res.status(201).json({
          success: true,
          data: { field },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleSchemaError(err, res, next);
      }
    }
  );

  /**
   * DELETE /api/v1/schema/fields/:fieldId
   */
  router.delete(
    '/fields/:fieldId',
    requirePermission('schema:manage'),
    refusePluginOwned('field'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
        const fieldId = String(req.params.fieldId);
        await deleteCustomField(db, fieldId);
        res.status(200).json({
          success: true,
          data: { deletedId: fieldId },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        handleSchemaError(err, res, next);
      }
    }
  );

  // ---- Model Builder (real tables). Records live under /api/v1/models/:model. ----
  const modelRoute =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction): void => {
      fn(req, res).catch((err: unknown) => sendSchemaError(err, res, next));
    };
  const ok = (res: Response, data: unknown, status = 200) =>
    res.status(status).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  const actorOf = (req: Request) => req.userSession?.user.username;
  /** True when If-Match names a version the stored definition no longer is (task 141). A missing model is not stale: the write answers its own 404. */
  const staleModel = async (req: Request): Promise<boolean> => {
    if (!req.header('if-match')) return false;
    const current = await getModel(getDatabase(), String(req.params.slug));
    return current !== null && ifMatchFailed(req, current);
  };
  const staleModelBody = () => ({
    success: false,
    error: { code: 'PRECONDITION_FAILED', message: 'This model definition changed since you read it. Read it again and retry.', httpStatus: 412 },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });

  /** GET /api/v1/schema/models: definitions with record counts. */
  router.get(
    '/models',
    requirePermission('schema:manage'),
    modelRoute(async (_req, res) => {
      const connection = getDatabase();
      const items = await listModels(connection);
      ok(res, { items: await Promise.all(items.map(async (m) => ({ ...m, recordCount: await countRows(connection, m.slug) }))) });
    })
  );

  router.get(
    '/models/:slug',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      const model = await getModel(getDatabase(), String(req.params.slug));
      if (!model) {
        sendSchemaError(new SchemaError('MODEL_NOT_FOUND', 'Model not found.', 404), res, () => undefined);
        return;
      }
      // Strong ETag of the definition (task 141): revalidation here, and the
      // version an If-Match write below is checked against.
      if (answerNotModified(req, res, model)) return;
      ok(res, model);
    })
  );

  /** POST /api/v1/schema/models: create a model and its table. Body: { slug, label, publicRead, fields }. */
  router.post(
    '/models',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      ok(res, await createModel(getDatabase(), req.body, { actor: actorOf(req) }), 201);
    })
  );

  /**
   * PUT /api/v1/schema/models/:slug: the full new definition (fields keep their `id`).
   * Renames and removals answer 409 CONFIRMATION_REQUIRED with the impact until `confirm: true` is sent.
   */
  router.put(
    '/models/:slug',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      if (await staleModel(req)) { res.status(412).json(staleModelBody()); return; }
      const { confirm, ...definition } = (req.body ?? {}) as Record<string, unknown>;
      ok(res, await updateModel(getDatabase(), String(req.params.slug), definition, { confirm: confirm === true, actor: actorOf(req) }));
    })
  );

  /**
   * POST /api/v1/schema/models/:slug/plan: dry run of the PUT above. Answers the DDL
   * statements, destructive steps with row counts, whether confirm is needed and every
   * blocker that would refuse the update. Applies nothing.
   */
  router.post(
    '/models/:slug/plan',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      const { confirm: _confirm, ...definition } = (req.body ?? {}) as Record<string, unknown>;
      ok(res, await planModelUpdate(getDatabase(), String(req.params.slug), definition));
    })
  );

  /** DELETE /api/v1/schema/models/:slug?confirm=true: drops the table after a backup. */
  router.delete(
    '/models/:slug',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      if (await staleModel(req)) { res.status(412).json(staleModelBody()); return; }
      ok(res, await deleteModel(getDatabase(), String(req.params.slug), { confirm: req.query.confirm === 'true', actor: actorOf(req) }));
    })
  );

  /** GET /api/v1/schema/models/:slug/changes: generated DDL history with SHA-256 hashes. */
  router.get(
    '/models/:slug/changes',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
      const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
      const slug = String(req.params.slug);
      const total = await countModelChanges(getDatabase(), slug);
      const items = await listModelChanges(getDatabase(), slug, { limit, offset: (page - 1) * limit });
      setPaginationLinks(req, res, { page, totalPages: Math.max(1, Math.ceil(total / limit)) });
      res.status(200).json({
        success: true,
        data: { items },
        meta: {
          timestamp: new Date().toISOString(),
          version: API_VERSION,
          pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
        },
      });
    })
  );

  /** GET /api/v1/schema/models/:slug/snapshots: rollback points kept 30 days (task 149). */
  router.get(
    '/models/:slug/snapshots',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      ok(res, { items: await listModelSnapshots(getDatabase(), String(req.params.slug)) });
    })
  );

  /** POST /api/v1/schema/models/:slug/rollback { changeId, confirm: true } (task 149). */
  router.post(
    '/models/:slug/rollback',
    requirePermission('schema:manage'),
    modelRoute(async (req, res) => {
      const parsed = z.object({ changeId: z.string().min(1).max(80), confirm: z.literal(true) }).strict().safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(422).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Give changeId and confirm: true. Rolling back replaces the model and its records with the snapshot.', httpStatus: 422 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      ok(res, await rollbackModelChange(getDatabase(), parsed.data.changeId, { confirm: true, actor: actorOf(req) }));
    })
  );

  return router;
}
