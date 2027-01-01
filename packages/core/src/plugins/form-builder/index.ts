/**
 * @module plugins/form-builder/index.ts
 * @description Form Builder plugin entry point & Express API router (/api/v1/forms).
 *
 * Related: TASK-602, TASK-603, FR-FORM-001
 */

import { fireHook } from '../../server/services/plugins/core-hooks.js';
import { createRateLimiter } from '../../server/middleware/rate-limit.js';
import { getEnvConfig } from '../../server/config/env.js';
import { createReadStream, statSync } from 'node:fs';
import { join } from 'node:path';
import multer from 'multer';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../../server/db/client.js';
import { requirePermission } from '../../server/middleware/auth.js';
import type { PluginContext } from '../../server/services/plugins/plugin-loader.js';
import {
  createForm,
  deleteForm,
  FORM_FIELD_TYPES,
  FORM_FILE_MAX_BYTES,
  FORM_FILE_MAX_FIELDS,
  FormError,
  getFormByIdOrSlug,
  listForms,
  countFormSubmissions,
  listFormSubmissions,
  resolveFormSubmissionFile,
  submissionsToCsv,
  submitForm,
  updateForm,
  type FormUpload,
} from './form-service.js';
import { fixUploadFileName } from '../../server/services/media/upload-name.js';
import { FormWebhookError, getFormWebhook, setFormWebhook } from './form-webhook.js';
import { eq } from 'drizzle-orm';
import { execGet } from '../../server/db/async-adapter.js';
import { plugins } from '../../server/db/schema.js';
import { getSiteDir } from '../../server/config/paths.js';
import { publicRouteCache } from '../../server/services/cache/route-cache.js';
import { can } from '../../server/services/auth/policy.js';
import { API_VERSION } from '../../server/http/api-version.js';
import { answerNotModified } from '../../server/http/etag.js';

const FormFieldSchema = z
  .object({
    key: z.string().trim().min(1).max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
    label: z.string().trim().min(1).max(80),
    type: z.enum(FORM_FIELD_TYPES),
    required: z.boolean().default(false),
    placeholder: z.string().max(120).optional(),
    options: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
    // Advanced field settings (task 130), honoured by the submission service:
    // help text under the label, the multi-step page, a show-only-when
    // condition, and a number field's smallest/largest answer.
    helpText: z.string().trim().min(1).max(300).optional(),
    step: z.number().int().min(1).max(20).optional(),
    showIf: z
      .object({
        field: z.string().trim().min(1).max(64),
        equals: z.string().trim().min(1).max(120),
      })
      .strict()
      .optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
  })
  .strict();

// Duplicate keys would overwrite each other in a submission; a dropdown or choice with no
// (or repeated) options can never be answered; options on other types are
// silently meaningless. Refuse all three with a named field. The same goes
// for the advanced settings: a condition on a missing/own/cyclic field, or a
// value the controlling field can never hold, would hide the field for ever,
// and min/max only mean something on a number field.
export const FieldsSchema = z
  .array(FormFieldSchema)
  .min(1, 'At least one field is required')
  .max(100)
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    fields.forEach((field, i) => {
      if (seen.has(field.key)) {
        ctx.addIssue({ code: 'custom', path: [i, 'key'], message: `Field key '${field.key}' is used more than once.` });
      }
      seen.add(field.key);
      if (field.type === 'select' || field.type === 'radio') {
        if (!field.options?.length) {
          ctx.addIssue({ code: 'custom', path: [i, 'options'], message: `Field '${field.label}' needs at least one choice.` });
        } else if (new Set(field.options).size !== field.options.length) {
          ctx.addIssue({ code: 'custom', path: [i, 'options'], message: `Field '${field.label}' has the same choice twice.` });
        }
      } else if (field.options !== undefined) {
        ctx.addIssue({ code: 'custom', path: [i, 'options'], message: `Field '${field.label}' cannot have choices: only a dropdown or a choice (radio) can.` });
      }
    });
    // One submission must stay bounded: a handful of private uploads, not a hundred.
    if (fields.filter((f) => f.type === 'file').length > FORM_FILE_MAX_FIELDS) {
      ctx.addIssue({ code: 'custom', path: [], message: `A form can have at most ${FORM_FILE_MAX_FIELDS} file fields.` });
    }
    const byKey = new Map(fields.map((f) => [f.key, f]));
    fields.forEach((field, i) => {
      if (field.type !== 'number' && (field.min !== undefined || field.max !== undefined)) {
        ctx.addIssue({ code: 'custom', path: [i, 'min'], message: `Field '${field.label}' cannot have a smallest/largest answer: only a number field can.` });
      }
      if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
        ctx.addIssue({ code: 'custom', path: [i, 'min'], message: `Field '${field.label}' has a smallest answer above its largest.` });
      }
      if (!field.showIf) return;
      const controller = byKey.get(field.showIf.field);
      if (!controller) {
        ctx.addIssue({ code: 'custom', path: [i, 'showIf', 'field'], message: `Field '${field.label}' is shown by a field this form does not have ('${field.showIf.field}').` });
        return;
      }
      if (controller.key === field.key) {
        ctx.addIssue({ code: 'custom', path: [i, 'showIf', 'field'], message: `Field '${field.label}' cannot be shown by itself.` });
        return;
      }
      // A cycle of conditions hides every field in it for ever.
      const chain = new Set([field.key]);
      let next: typeof controller | undefined = controller;
      while (next?.showIf) {
        if (chain.has(next.key)) {
          ctx.addIssue({ code: 'custom', path: [i, 'showIf', 'field'], message: `Field '${field.label}' is part of a circle of show-only-when conditions, so it could never be shown.` });
          break;
        }
        chain.add(next.key);
        next = byKey.get(next.showIf.field);
      }
      // The named value must be one the controlling field can actually hold.
      const equals = field.showIf.equals;
      const impossible =
        ((controller.type === 'select' || controller.type === 'radio') && !(controller.options ?? []).includes(equals)) ||
        ((controller.type === 'checkbox' || controller.type === 'consent' || controller.type === 'file') && equals !== 'yes') ||
        (controller.type === 'number' && !Number.isFinite(Number(equals)));
      if (impossible) {
        ctx.addIssue({ code: 'custom', path: [i, 'showIf', 'equals'], message: `Field '${field.label}' would never be shown: '${controller.label}' can never be '${equals}'.` });
      }
    });
  });

// A slug is looked up beside the form id, so it must not look like one (UUID),
// and must be a real slug rather than hyphens alone.
const SlugSchema = z
  .string()
  .trim()
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase letters, numbers and single hyphens.')
  .refine((slug) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(slug), {
    message: 'Slug must not look like a form id.',
  });

const UpdateFormSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    // Accepted and ignored: the slug never changes (posts embed forms by slug).
    slug: z.string().optional(),
    fields: FieldsSchema,
    notifyEmail: z.string().trim().email().optional().or(z.literal('')),
    successMessage: z.string().trim().max(300).optional(),
  })
  .strict();

const CreateFormSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    slug: SlugSchema.optional(),
    fields: FieldsSchema,
    notifyEmail: z.string().trim().email().optional().or(z.literal('')),
    successMessage: z.string().trim().max(300).optional(),
  })
  .strict();

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

type Detail = { path: string; message: string };

function validationError(res: Response, details: Detail[], message = 'Invalid form configuration.'): void {
  res.status(400).json({
    success: false,
    error: { code: 'VALIDATION_ERROR', message, details, httpStatus: 400 },
    meta: meta(),
  });
}

/** Unknown or repeated query values are refused, never silently ignored/coerced. */
function refuseQuery(req: Request, res: Response, allowed: readonly string[] = []): boolean {
  const details: Detail[] = [];
  for (const [key, value] of Object.entries(req.query)) {
    if (!allowed.includes(key)) details.push({ path: key, message: `Unknown query parameter '${key}'.` });
    else if (typeof value !== 'string') details.push({ path: key, message: `Query parameter '${key}' must be given once.` });
  }
  if (!details.length) return false;
  validationError(res, details, 'Invalid query.');
  return true;
}

/** Signed-in/personal answers must never sit in a shared cache. */
function privateAnswer(res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vary', 'Cookie, Authorization');
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

const FormWebhookSchema = z
  .object({
    // Empty removes the webhook. The secret is write-only: omit it to keep
    // the current one (or have one generated and shown once).
    url: z.string().trim().max(2000),
    secret: z.string().trim().min(16).max(200).optional(),
  })
  .strict();

function handleFormError(err: unknown, res: Response, next: NextFunction): void {
  // Webhook address checks raise their own typed error with the same shape.
  const typed =
    err instanceof Error &&
    'code' in err &&
    typeof (err as { code: unknown }).code === 'string' &&
    'httpStatus' in err &&
    typeof (err as { httpStatus: unknown }).httpStatus === 'number'
      ? (err as Error & { code: string; httpStatus: number })
      : null;
  if (err instanceof FormError || err instanceof FormWebhookError || typed) {
    const shown = err instanceof FormError || err instanceof FormWebhookError ? err : typed!;
    res.status(shown.httpStatus).json({
      success: false,
      error: {
        code: shown.code,
        message: shown.message,
        httpStatus: shown.httpStatus,
      },
      meta: meta(),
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
          meta: meta(),
        });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  // Authors and up list forms (to insert them in posts); subscribers have posts:read but not posts:create.
  // Only forms:manage sees where notifications are sent (as on the public read).
  router.get('/', requirePermission('posts:create'), async (req: Request, res: Response) => {
    if (refuseQuery(req, res)) return;
    const { db } = getDatabase(getDbPath());
    const forms = await listForms(db);
    const items = can(req.userSession?.user, 'forms:manage')
      ? forms
      : forms.map(({ notifyEmail: _notifyEmail, ...rest }) => rest);
    privateAnswer(res);
    res.status(200).json({
      success: true,
      data: { items },
      meta: meta(),
    });
  });

  router.get('/:idOrSlug', async (req: Request, res: Response) => {
    if (refuseQuery(req, res)) return;
    const { db } = getDatabase(getDbPath());
    const form = await getFormByIdOrSlug(db, String(req.params.idOrSlug));
    if (!form) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({
        success: false,
        error: { code: 'FORM_NOT_FOUND', message: 'Form not found.', httpStatus: 404 },
        meta: meta(),
      });
      return;
    }
    // Public endpoint (forms render on the site): never reveal where notifications are sent.
    const { notifyEmail: _notifyEmail, ...publicForm } = form;
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    if (answerNotModified(req, res, publicForm)) return;
    res.status(200).json({
      success: true,
      data: { form: publicForm },
      meta: meta(),
    });
  });

  router.post(
    '/',
    // Forms decide where visitors' data goes (notification email, fields): editors and up, like their submissions.
    requirePermission('forms:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (refuseQuery(req, res)) return;
      const parsed = CreateFormSchema.safeParse(req.body);
      if (!parsed.success) {
        validationError(res, parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const form = await createForm(db, parsed.data);
        // Pages embed forms by slug: drop cached pages so they show the change (scan B14).
        publicRouteCache.invalidateAll();
        privateAnswer(res);
        res.status(201).json({
          success: true,
          data: { form },
          meta: meta(),
        });
      } catch (err) {
        handleFormError(err, res, next);
      }
    }
  );

  router.delete('/:id', requirePermission('forms:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseQuery(req, res)) return;
    if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']) {
      validationError(res, [{ path: 'body', message: 'Deleting a form takes no body.' }], 'Invalid request.');
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const id = String(req.params.id);
      await deleteForm(db, id);
      publicRouteCache.invalidateAll();
      privateAnswer(res);
      res.status(200).json({
        success: true,
        data: { deletedId: id },
        meta: meta(),
      });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  router.put('/:id', requirePermission('forms:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseQuery(req, res)) return;
    const parsed = UpdateFormSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const form = await updateForm(db, String(req.params.id), parsed.data);
      publicRouteCache.invalidateAll();
      privateAnswer(res);
      res.status(200).json({ success: true, data: { form }, meta: meta() });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  // A form's own signed webhook (task 130): managers only, the secret is
  // write-only (a generated one is shown once in the PUT answer), and the
  // address never appears on the public/author form reads.
  router.get('/:id/webhook', requirePermission('forms:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseQuery(req, res)) return;
    try {
      const { db } = getDatabase(getDbPath());
      const form = await getFormByIdOrSlug(db, String(req.params.id));
      if (!form || form.id !== String(req.params.id)) {
        throw new FormError('FORM_NOT_FOUND', 'Form not found.', 404);
      }
      privateAnswer(res);
      res.status(200).json({ success: true, data: await getFormWebhook(db, form.id), meta: meta() });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  router.put('/:id/webhook', requirePermission('forms:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseQuery(req, res)) return;
    const parsed = FormWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const saved = await setFormWebhook(db, String(req.params.id), parsed.data);
      privateAnswer(res);
      res.status(200).json({ success: true, data: saved, meta: meta() });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  router.delete('/:id/webhook', requirePermission('forms:manage'), async (req: Request, res: Response, next: NextFunction) => {
    if (refuseQuery(req, res)) return;
    if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']) {
      validationError(res, [{ path: 'body', message: 'Removing a form webhook takes no body.' }], 'Invalid request.');
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const saved = await setFormWebhook(db, String(req.params.id), { url: '' });
      privateAnswer(res);
      res.status(200).json({ success: true, data: saved, meta: meta() });
    } catch (err) {
      handleFormError(err, res, next);
    }
  });

  // Submissions hold visitors' personal data (names, emails, IPs): editors and up only.
  router.get('/:id/submissions.csv', requirePermission('forms:manage'), async (req: Request, res: Response) => {
    if (refuseQuery(req, res)) return;
    const { db } = getDatabase(getDbPath());
    const form = await getFormByIdOrSlug(db, String(req.params.id));
    if (!form) {
      privateAnswer(res);
      res.status(404).json({
        success: false,
        error: { code: 'FORM_NOT_FOUND', message: 'Form not found.', httpStatus: 404 },
        meta: meta(),
      });
      return;
    }
    const csv = submissionsToCsv(form, await listFormSubmissions(db, form.id));
    privateAnswer(res);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${form.slug}-submissions.csv"`);
    res.status(200).send(csv);
  });

  router.get('/:id/submissions', requirePermission('forms:manage'), async (req: Request, res: Response) => {
    if (refuseQuery(req, res, ['page', 'limit'])) return;
    const details: Detail[] = [];
    const paging = (key: 'page' | 'limit', fallback: number, max: number): number => {
      const raw = req.query[key];
      if (raw === undefined) return fallback;
      if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) {
        details.push({ path: key, message: `'${key}' must be a whole number from 1 to ${max}.` });
        return fallback;
      }
      return Number(raw);
    };
    const page = paging('page', 1, 1_000_000);
    const limit = paging('limit', 100, 500);
    if (details.length) {
      validationError(res, details, 'Invalid query.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const form = await getFormByIdOrSlug(db, String(req.params.id));
    if (!form) {
      privateAnswer(res);
      res.status(404).json({
        success: false,
        error: { code: 'FORM_NOT_FOUND', message: 'Form not found.', httpStatus: 404 },
        meta: meta(),
      });
      return;
    }
    const total = await countFormSubmissions(db, form.id);
    const items = await listFormSubmissions(db, form.id, { limit, offset: (page - 1) * limit });
    privateAnswer(res);
    res.status(200).json({
      success: true,
      data: { items },
      meta: {
        ...meta(),
        pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  });

  // A stored upload is private: only a forms manager can download it, always
  // as an attachment of no claimed type, so it can never render on the site.
  router.get(
    '/:id/submissions/:submissionId/files/:fieldKey',
    requirePermission('forms:manage'),
    async (req: Request, res: Response) => {
      if (refuseQuery(req, res)) return;
      const { db } = getDatabase(getDbPath());
      const file = await resolveFormSubmissionFile(
        db,
        String(req.params.id),
        String(req.params.submissionId),
        String(req.params.fieldKey)
      );
      privateAnswer(res);
      if (!file) {
        res.status(404).json({
          success: false,
          error: { code: 'FORM_FILE_NOT_FOUND', message: 'That uploaded file was not found.', httpStatus: 404 },
          meta: meta(),
        });
        return;
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.setHeader('Content-Length', String(statSync(file.path).size));
      const stream = createReadStream(file.path);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    }
  );

  /**
   * POST /api/v1/forms/:formId/submit
   * Public endpoint with Honeypot spam protection.
   */
  router.post('/:formId/submit', createRateLimiter({ name: 'forms', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      // A form with a file field posts multipart; everything else keeps the
      // JSON / url-encoded body the app already parsed. The multipart caps
      // mirror the service: a few files of a few MB, bounded text fields.
      let files: Record<string, FormUpload> | undefined;
      if (req.is('multipart/form-data')) {
        files = await new Promise<Record<string, FormUpload>>((resolve, reject) => {
          multer({
            storage: multer.memoryStorage(),
            limits: {
              fileSize: FORM_FILE_MAX_BYTES,
              files: FORM_FILE_MAX_FIELDS,
              fields: 101,
              fieldSize: 64 * 1024,
              fieldNameSize: 100,
              parts: 120,
            },
          }).any()(req, res, (err?: unknown) => {
            if (err) {
              const code = (err as { code?: string }).code;
              reject(
                code === 'LIMIT_FILE_SIZE'
                  ? new FormError('VALIDATION_ERROR', `An uploaded file is too large (at most ${Math.round(FORM_FILE_MAX_BYTES / (1024 * 1024))} MB).`, 413)
                  : new FormError('VALIDATION_ERROR', 'The form could not be read. Please check the fields and files and try again.', 400)
              );
              return;
            }
            const out: Record<string, FormUpload> = {};
            for (const part of (req.files as Express.Multer.File[] | undefined) ?? []) {
              // A file input left empty arrives as a part with no name: that
              // is "no file chosen", not an upload.
              if (!part.originalname) continue;
              if (out[part.fieldname]) {
                reject(new FormError('VALIDATION_ERROR', `Field '${part.fieldname}' takes one file only.`, 400));
                return;
              }
              out[part.fieldname] = { originalName: fixUploadFileName(part.originalname), bytes: part.buffer };
            }
            resolve(out);
          });
        });
      }
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        throw new FormError('VALIDATION_ERROR', 'A submission must be an object of field values.', 400);
      }
      const payload = req.body as Record<string, unknown>;
      const result = await submitForm(db, {
        formIdOrSlug: String(req.params.formId),
        payload,
        files,
        ipAddress: req.ip ?? req.socket.remoteAddress,
      });
      // Visitors' stored data only (no stray keys, no honeypot, nothing for
      // spam): the consent screen says so for hooks:form_submitted.
      if (!result.isSpam) {
        fireHook('form_submitted', { form: String(req.params.formId), submissionId: result.submissionId, fields: result.data });
      }

      if (isBrowserFormPost(req)) {
        sendFormPage(res, 200, 'Thank you', result.message, backLink(req));
        return;
      }
      res.status(200).json({
        success: true,
        data: { message: result.message, submissionId: result.submissionId },
        meta: meta(),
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

/**
 * A classic HTML form post from a browser (a visual-editor form widget, no
 * JavaScript): the browser asks for HTML by name. An API client sending
 * multipart with a generic Accept gets the JSON answer, not a thank-you page.
 */
function isBrowserFormPost(req: Request): boolean {
  return (
    Boolean(req.is('application/x-www-form-urlencoded') || req.is('multipart/form-data')) &&
    (req.get('accept') ?? '').includes('text/html')
  );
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
