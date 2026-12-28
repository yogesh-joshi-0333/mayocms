/**
 * @module routes/webhooks.ts
 * @description Event-driven Webhooks CRUD & delivery log API (/api/v1/webhooks).
 */

import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { getSiteDir } from '../config/paths.js';
import {
  countWebhooks,
  createWebhook,
  deleteWebhook,
  dispatchWebhookEvent,
  listWebhookDeliveries,
  listWebhooks,
  SUPPORTED_WEBHOOK_EVENTS,
  updateWebhook,
  WebhookError,
} from '../services/webhooks/webhook-service.js';
import { API_VERSION } from '../http/api-version.js';

const CreateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().url().max(500),
  events: z.array(z.string().trim().min(1)).min(1),
  secret: z.string().trim().min(8).max(200).optional(),
  isActive: z.boolean().optional(),
});

const UpdateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  url: z.string().trim().url().max(500).optional(),
  events: z.array(z.string().trim().min(1)).min(1).optional(),
  isActive: z.boolean().optional(),
});

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
}

export function webhooksRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
    const total = await countWebhooks(db);
    res.status(200).json({
      success: true,
      data: {
        items: await listWebhooks(db, { limit, offset: (page - 1) * limit }),
        supportedEvents: SUPPORTED_WEBHOOK_EVENTS,
      },
      meta: {
        timestamp: new Date().toISOString(),
        version: API_VERSION,
        pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  });

  router.post(
    '/',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = CreateWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid webhook payload.',
            details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
            httpStatus: 400,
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

  router.put(
    '/:id',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = UpdateWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook update payload.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const { db } = getDatabase(getDbPath());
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
    }
  );

  router.delete(
    '/:id',
    requirePermission('settings:manage'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { db } = getDatabase(getDbPath());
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

  router.get('/:id/deliveries', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = await listWebhookDeliveries(db, String(req.params.id ?? ''));
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.post('/:id/test', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const webhookId = String(req.params.id ?? '');
    if (!(await listWebhooks(db)).some((w) => w.id === webhookId)) {
      res.status(404).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found.', httpStatus: 404 },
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
