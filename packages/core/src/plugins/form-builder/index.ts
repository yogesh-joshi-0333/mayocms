/**
 * @module plugins/form-builder/index.ts
 * @description Form Builder plugin entry point & Express API router (/api/v1/forms).
 *
 * Related: TASK-602, TASK-603, FR-FORM-001
 */

import { createRateLimiter } from '../../server/middleware/rate-limit.js';
import { getEnvConfig } from '../../server/config/env.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../../server/db/client.js';
import { requirePermission } from '../../server/middleware/auth.js';
import type { PluginContext } from '../../server/services/plugins/plugin-loader.js';
import {
  createForm,
  deleteForm,
  FormError,
  getFormByIdOrSlug,
  listForms,
  listFormSubmissions,
  submitForm,
} from './form-service.js';
import { getSiteDir } from '../../server/config/paths.js';

const FormFieldSchema = z.object({
  key: z.string().trim().min(1).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(['text', 'email', 'textarea', 'select']),
  required: z.boolean().default(false),
  placeholder: z.string().max(120).optional(),
  options: z.array(z.string()).optional(),
});

const CreateFormSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: z.string().trim().regex(/^[a-z0-9-]+$/).optional(),
  fields: z.array(FormFieldSchema).min(1, 'At least one field is required'),
  notifyEmail: z.string().trim().email().optional().or(z.literal('')),
  successMessage: z.string().trim().max(300).optional(),
});

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

function handleFormError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof FormError) {
    res.status(err.httpStatus).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        httpStatus: err.httpStatus,
      },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
    return;
  }
  next(err);
}

export function createFormsRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('posts:read'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = await listForms(db);
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.get('/:idOrSlug', async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const form = await getFormByIdOrSlug(db, String(req.params.idOrSlug));
    if (!form) {
      res.status(404).json({
        success: false,
        error: { code: 'FORM_NOT_FOUND', message: 'Form not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }
    res.status(200).json({
      success: true,
      data: { form },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.post(
    '/',
    requirePermission('posts:create'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = CreateFormSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid form configuration.',
            details: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const form = await createForm(db, parsed.data);
        res.status(201).json({
          success: true,
          data: { form },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        handleFormError(err, res, next);
      }
    }
  );

  router.delete('/:id', requirePermission('posts:delete'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const id = String(req.params.id);
      await deleteForm(db, id);
      res.status(200).json({
        success: true,
        data: { deletedId: id },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  router.get('/:id/submissions', requirePermission('posts:read'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = await listFormSubmissions(db, String(req.params.id));
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/forms/:formId/submit
   * Public endpoint with Honeypot spam protection.
   */
  router.post('/:formId/submit', createRateLimiter({ name: 'forms', max: getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const result = await submitForm(db, {
        formIdOrSlug: String(req.params.formId),
        payload,
        ipAddress: req.ip ?? req.socket.remoteAddress,
      });

      res.status(200).json({
        success: true,
        data: { message: result.message, submissionId: result.submissionId },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  return router;
}

export function register(ctx: PluginContext): void {
  ctx.mountApiRouter('/forms', createFormsRouter());
}
