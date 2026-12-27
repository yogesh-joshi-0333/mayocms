/**
 * @module plugins/form-builder/index.ts
 * @description Form Builder plugin entry point & Express API router (/api/v1/forms).
 *
 * Related: TASK-602, TASK-603, FR-FORM-001
 */

import { fireHook } from '../../server/services/plugins/core-hooks.js';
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
  countFormSubmissions,
  listFormSubmissions,
  submissionsToCsv,
  submitForm,
  updateForm,
} from './form-service.js';
import { eq } from 'drizzle-orm';
import { execGet } from '../../server/db/async-adapter.js';
import { plugins } from '../../server/db/schema.js';
import { getSiteDir } from '../../server/config/paths.js';
import { publicRouteCache } from '../../server/services/cache/route-cache.js';

const FormFieldSchema = z.object({
  key: z.string().trim().min(1).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(['text', 'email', 'textarea', 'select']),
  required: z.boolean().default(false),
  placeholder: z.string().max(120).optional(),
  options: z.array(z.string()).optional(),
});

const UpdateFormSchema = z.object({
  name: z.string().trim().min(1).max(100),
  fields: z.array(FormFieldSchema).min(1, 'At least one field is required'),
  notifyEmail: z.string().trim().email().optional().or(z.literal('')),
  successMessage: z.string().trim().max(300).optional(),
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

  // The forms API exists only while the form-builder plugin is active.
  router.use(async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const row = await execGet(db.select({ isActive: plugins.isActive }).from(plugins).where(eq(plugins.slug, 'form-builder')));
      if (row && !row.isActive) {
        res.status(404).json({
          success: false,
          error: { code: 'PLUGIN_INACTIVE', message: 'The Form Builder plugin is turned off.', httpStatus: 404 },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  // Authors and up list forms (to insert them in posts); subscribers have posts:read but not posts:create.
  router.get('/', requirePermission('posts:create'), async (_req: Request, res: Response) => {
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
    // Public endpoint (forms render on the site): never reveal where notifications are sent.
    const { notifyEmail: _notifyEmail, ...publicForm } = form;
    res.status(200).json({
      success: true,
      data: { form: publicForm },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  router.post(
    '/',
    // Forms decide where visitors' data goes (notification email, fields): editors and up, like their submissions.
    requirePermission('forms:manage'),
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
        // Pages embed forms by slug: drop cached pages so they show the change (scan B14).
        publicRouteCache.invalidateAll();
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

  router.delete('/:id', requirePermission('forms:manage'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const id = String(req.params.id);
      await deleteForm(db, id);
      publicRouteCache.invalidateAll();
      res.status(200).json({
        success: true,
        data: { deletedId: id },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  router.put('/:id', requirePermission('forms:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = UpdateFormSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid form configuration.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const form = await updateForm(db, String(req.params.id), parsed.data);
      publicRouteCache.invalidateAll();
      res.status(200).json({ success: true, data: { form }, meta: { timestamp: new Date().toISOString(), version: '1.0.0' } });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  // Submissions hold visitors' personal data (names, emails, IPs): editors and up only.
  router.get('/:id/submissions.csv', requirePermission('forms:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const form = await getFormByIdOrSlug(db, String(req.params.id));
    if (!form) {
      res.status(404).json({
        success: false,
        error: { code: 'FORM_NOT_FOUND', message: 'Form not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }
    const csv = submissionsToCsv(form, await listFormSubmissions(db, form.id));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${form.slug}-submissions.csv"`);
    res.status(200).send(csv);
  });

  router.get('/:id/submissions', requirePermission('forms:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
    const formId = String(req.params.id);
    const total = await countFormSubmissions(db, formId);
    const items = await listFormSubmissions(db, formId, { limit, offset: (page - 1) * limit });
    res.status(200).json({
      success: true,
      data: { items },
      meta: {
        timestamp: new Date().toISOString(),
        version: '1.0.0',
        pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  });

  /**
   * POST /api/v1/forms/:formId/submit
   * Public endpoint with Honeypot spam protection.
   */
  router.post('/:formId/submit', createRateLimiter({ name: 'forms', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response, next: NextFunction) => {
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
      // Visitors' entered data: the consent screen says so for hooks:form_submitted.
      fireHook('form_submitted', { form: String(req.params.formId), submissionId: result.submissionId, fields: payload });

      if (isBrowserFormPost(req)) {
        sendFormPage(res, 200, 'Thank you', result.message, backLink(req));
        return;
      }
      res.status(200).json({
        success: true,
        data: { message: result.message, submissionId: result.submissionId },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      if (isBrowserFormPost(req)) {
        const message = err instanceof Error && 'httpStatus' in err ? err.message : 'The form could not be sent. Please try again.';
        const status = err instanceof Error && 'httpStatus' in err ? Number((err as { httpStatus: number }).httpStatus) || 400 : 500;
        sendFormPage(res, status, 'The form was not sent', message, backLink(req));
        return;
      }
      handleFormError(err, res, next);
    }
  });

  return router;
}

/** A classic HTML form post from a browser (a visual-editor form widget, no JavaScript). */
function isBrowserFormPost(req: Request): boolean {
  return Boolean(req.is('application/x-www-form-urlencoded')) && Boolean(req.accepts(['html', 'json']) === 'html');
}

/** Same-site page to go back to (never an open redirect). */
function backLink(req: Request): string {
  const ref = req.get('referer');
  if (!ref) return '/';
  try {
    const url = new URL(ref);
    return url.host === req.get('host') ? `${url.pathname}${url.search}` : '/';
  } catch {
    return '/';
  }
}

function sendFormPage(res: Response, status: number, title: string, message: string, back: string): void {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  res
    .status(status)
    .type('html')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;text-align:center">` +
        `<h1>${esc(title)}</h1><p>${esc(message)}</p><p><a href="${esc(back)}">Back to the page</a></p></body></html>`
    );
}

export function register(ctx: PluginContext): void {
  ctx.mountApiRouter('/forms', createFormsRouter());
}
