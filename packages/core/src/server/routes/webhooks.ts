/**
 * @module routes/webhooks.ts
 * @description Event-driven Webhooks CRUD & delivery log API (/api/v1/webhooks).
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { getSiteDir } from '../config/paths.js';
import {
  countWebhooks,
  countWebhookDeliveries,
  createWebhook,
  deleteWebhook,
  dispatchWebhookEvent,
  getWebhook,
  getWebhookDelivery,
  getWebhookStats,
  listWebhookDeliveries,
  listWebhooks,
  redeliverFailedDeliveries,
  purgeWebhookDeliveries,
  redeliverWebhookDelivery,
  rotateWebhookSecret,
  SUPPORTED_WEBHOOK_EVENTS,
  WEBHOOK_EVENT_REGISTRY,
  WEBHOOK_EVENT_REGISTRY_VERSION,
  updateWebhook,
  WEBHOOK_SORT_FIELDS,
  WebhookError,
  type WebhookDeliveryStatus,
  type WebhookSortField,
} from '../services/webhooks/webhook-service.js';
import { API_VERSION } from '../http/api-version.js';
import { rejectNonEmptyBody, setPaginationLinks } from '../http/respond.js';
import { parsePageLimit, refuseUnexpectedInput, sendInputError } from '../http/strict-input.js';

import { answerNotModified, ifMatchOk } from '../http/etag.js';
import { applyFields } from '../http/list-query.js';
import { parseBooleanFilter, parseFields, parseSearch, parseSort, sendListQueryError } from '../http/list-contract.js';
const CreateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().url().max(500),
  events: z.array(z.string().trim().min(1).max(64)).min(1).max(20),
  secret: z.string().trim().min(8).max(200).optional(),
  isActive: z.boolean().optional(),
}).strict();

const UpdateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  url: z.string().trim().url().max(500).optional(),
  events: z.array(z.string().trim().min(1).max(64)).min(1).max(20).optional(),
  isActive: z.boolean().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: 'Send at least one field to change.' });

const PurgeDeliveriesSchema = z.object({
  olderThanDays: z.number().int().min(1).max(365).optional(),
  status: z.enum(['success', 'failed']).optional(),
}).strict();

const RotateSecretSchema = z.object({ secret: z.string().trim().min(8).max(200).optional() }).strict();
const DELIVERY_STATUSES: WebhookDeliveryStatus[] = ['pending', 'success', 'failed'];

function sendWebhookError(res: Response, err: unknown, next: NextFunction): void {
  if (err instanceof WebhookError) {
    res.status(err.httpStatus).json({
      success: false,
      error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  next(err);
}

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
}

const WEBHOOK_FIELDS = ['id', 'name', 'url', 'events', 'isActive', 'previousSecretExpiresAt', 'createdAt', 'updatedAt'] as const;

export function webhooksRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const isActive = parseBooleanFilter(res, req.query.active, 'active');
    if (isActive === null) return;
    const event = typeof req.query.event === 'string' ? req.query.event : undefined;
    if (event !== undefined && !(SUPPORTED_WEBHOOK_EVENTS as readonly string[]).includes(event)) {
      sendListQueryError(res, [
        { path: 'event', message: `Unknown webhook event '${event}'. Supported: ${SUPPORTED_WEBHOOK_EVENTS.join(', ')}.` },
      ]);
      return;
    }
    const sort = parseSort(res, req.query.sort, WEBHOOK_SORT_FIELDS);
    if (sort === null) return;
    const fields = parseFields(res, req.query.fields, WEBHOOK_FIELDS);
    if (fields === null) return;
    const filters = {
      isActive,
      event,
      search: parseSearch(req.query.search),
      sort: sort ? { field: sort.field as WebhookSortField, direction: sort.direction } : undefined,
    };
    const paging = parsePageLimit(req, res, { defaultLimit: 100, maxLimit: 500 });
    if (!paging) return;
    const { page, limit } = paging;
    const { db } = getDatabase(getDbPath());
    const total = await countWebhooks(db, filters);
    setPaginationLinks(req, res, { page, totalPages: Math.max(1, Math.ceil(total / limit)) });
    res.status(200).json({
      success: true,
      data: {
        items: applyFields((await listWebhooks(db, { ...filters, limit, offset: (page - 1) * limit })) as unknown as Array<Record<string, unknown>>, fields ?? null),
        supportedEvents: SUPPORTED_WEBHOOK_EVENTS,
      },
      meta: {
        timestamp: new Date().toISOString(),
        version: API_VERSION,
        pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  });

  /** GET /api/v1/webhooks/events: the versioned event registry (payload shapes, task 146). */
  router.get('/events', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const data = { version: WEBHOOK_EVENT_REGISTRY_VERSION, events: WEBHOOK_EVENT_REGISTRY };
    if (answerNotModified(req, res, data)) return;
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.get('/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const webhook = await getWebhook(db, String(req.params.id ?? ''));
    if (!webhook) {
      res.status(404).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (answerNotModified(req, res, webhook)) return;
    res.status(200).json({ success: true, data: { webhook }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.post(
    '/',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      // The answer carries the signing secret, shown once: never store it.
      res.setHeader('Cache-Control', 'private, no-store');
      const parsed = CreateWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        const status = parsed.error.issues.some((i) => i.code === 'unrecognized_keys') ? 400 : 422;
        res.status(status).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: plainValidationMessage(parsed.error.issues, 'Invalid webhook payload.'),
            details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code })),
            httpStatus: status,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        const created = await createWebhook(db, parsed.data);
        res.status(201).json({
          success: true,
          data: created,
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        if (err instanceof WebhookError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        next(err);
      }
    }
  );

  // PUT and PATCH both take a partial update (every field is optional).
  const updateHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const parsed = UpdateWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid webhook update payload.'), details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
        if (req.header('if-match')) {
          const current = await getWebhook(db, String(req.params.id ?? ''));
          if (!current) throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
          if (!ifMatchOk(req, res, current, 'webhook')) return;
        }
        const webhook = await updateWebhook(db, String(req.params.id ?? ''), parsed.data);
        res.status(200).json({
          success: true,
          data: { webhook },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        if (err instanceof WebhookError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        next(err);
      }
  };
  router.put('/:id', requirePermission('settings:manage'), updateHandler);
  router.patch('/:id', requirePermission('settings:manage'), updateHandler);

  router.delete(
    '/:id',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (refuseUnexpectedInput(req, res)) return;
      try {
        const { db } = getDatabase(getDbPath());
        if (req.header('if-match')) {
          const current = await getWebhook(db, String(req.params.id ?? ''));
          if (!current) throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
          if (!ifMatchOk(req, res, current, 'webhook')) return;
        }
        await deleteWebhook(db, String(req.params.id ?? ''));
        res.status(200).json({
          success: true,
          data: { deleted: true },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        if (err instanceof WebhookError) {
          res.status(err.httpStatus).json({
            success: false,
            error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return;
        }
        next(err);
      }
    }
  );

  // One webhook (never its secret), with ETag/304 (task 141).
  router.get('/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const webhook = await getWebhook(db, String(req.params.id ?? ''));
    if (!webhook) {
      res.status(404).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (answerNotModified(req, res, webhook)) return;
    res.status(200).json({ success: true, data: { webhook }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.get('/:id/deliveries', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const webhookId = String(req.params.id ?? '');
    if (!(await getWebhook(db, webhookId))) {
      res.status(404).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    if (req.query.status !== undefined && (status === undefined || !(DELIVERY_STATUSES as string[]).includes(status))) {
      sendInputError(res, [{ path: 'status', message: 'Unknown delivery status. Use pending, success or failed.' }]);
      return;
    }
    const paging = parsePageLimit(req, res, { defaultLimit: 50, maxLimit: 200 });
    if (!paging) return;
    const { page, limit } = paging;
    const event = typeof req.query.event === 'string' ? req.query.event : undefined;
    // Same refusal as the webhook list (tasks 140/145): a typo'd event filter
    // is a 422 with details, not a silently empty delivery log.
    if (req.query.event !== undefined && (event === undefined || !(SUPPORTED_WEBHOOK_EVENTS as readonly string[]).includes(event))) {
      sendListQueryError(res, [
        { path: 'event', message: `Unknown webhook event '${String(req.query.event)}'. Supported: ${SUPPORTED_WEBHOOK_EVENTS.join(', ')}.` },
      ]);
      return;
    }
    const total = await countWebhookDeliveries(db, webhookId, status as WebhookDeliveryStatus | undefined, event);
    const items = await listWebhookDeliveries(db, webhookId, {
      status: status as WebhookDeliveryStatus | undefined,
      event,
      limit,
      offset: (page - 1) * limit,
    });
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
  });

  router.get('/:id/deliveries/:deliveryId', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const delivery = await getWebhookDelivery(db, String(req.params.id ?? ''), String(req.params.deliveryId ?? ''));
    if (!delivery) {
      res.status(404).json({
        success: false,
        error: { code: 'DELIVERY_NOT_FOUND', message: 'Webhook delivery not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (answerNotModified(req, res, { delivery })) return;
    res.status(200).json({
      success: true,
      data: { delivery },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.get('/:id/stats', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const stats = await getWebhookStats(db, String(req.params.id ?? ''));
    if (!stats) {
      res.status(404).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (answerNotModified(req, res, { stats })) return;
    res.status(200).json({
      success: true,
      data: { stats },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.post(
    '/:id/deliveries/redeliver-failed',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const limit = body.limit === undefined ? 25 : body.limit;
      if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 100) {
        sendListQueryError(res, [{ path: 'limit', message: 'limit must be a whole number from 1 to 100.' }]);
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const result = await redeliverFailedDeliveries(db, String(req.params.id ?? ''), limit as number);
        res.status(202).json({
          success: true,
          data: result,
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        sendWebhookError(res, err, next);
      }
    }
  );

  router.post(
    '/:id/deliveries/purge',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = PurgeDeliveriesSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'olderThanDays must be 1-365 and status success or failed (pending deliveries are never purged).', details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const purged = await purgeWebhookDeliveries(db, String(req.params.id ?? ''), parsed.data);
        res.status(200).json({ success: true, data: { purged }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      } catch (err) {
        sendWebhookError(res, err, next);
      }
    }
  );

  router.post(
    '/:id/rotate-secret',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      // The answer carries the new signing secret, shown once: never store it.
      res.setHeader('Cache-Control', 'private, no-store');
      const parsed = RotateSecretSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Secret must be 8-200 characters.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      try {
        const { db } = getDatabase(getDbPath());
        const rotated = await rotateWebhookSecret(db, String(req.params.id ?? ''), parsed.data.secret);
        res.status(200).json({
          success: true,
          data: rotated,
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        sendWebhookError(res, err, next);
      }
    }
  );

  router.post(
    '/:id/deliveries/:deliveryId/redeliver',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      if (rejectNonEmptyBody(req, res)) return;
      try {
        const { db } = getDatabase(getDbPath());
        const delivery = await redeliverWebhookDelivery(db, String(req.params.id ?? ''), String(req.params.deliveryId ?? ''));
        res.status(202).json({
          success: true,
          data: { delivery },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        sendWebhookError(res, err, next);
      }
    }
  );

  router.post('/:id/test', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    if (rejectNonEmptyBody(req, res)) return;
    const { db } = getDatabase(getDbPath());
    const webhookId = String(req.params.id ?? '');
    const webhook = await getWebhook(db, webhookId);
    if (!webhook) {
      res.status(404).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (!webhook.isActive) {
      res.status(409).json({
        success: false,
        error: { code: 'WEBHOOK_DISABLED', message: 'This webhook is turned off, so no test was sent. Turn it on first, then send the test.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const deliveryIds = await dispatchWebhookEvent(
      db,
      'webhook:test',
      {
        webhookId,
        message: 'Test webhook delivery from Mayo CMS',
      },
      webhookId
    );
    res.status(202).json({
      success: true,
      data: { queuedDeliveries: deliveryIds },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
