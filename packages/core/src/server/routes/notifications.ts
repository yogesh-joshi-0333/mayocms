/**
 * @module routes/notifications.ts
 * @description Notification centre API (/api/v1/notifications, tasks 79/80).
 * Everything is scoped to the signed-in person; the only public route is the
 * signed one-click unsubscribe, which can only turn one category's email off.
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { requireAuth } from '../middleware/auth.js';
import { scopedCredentialRefused } from '../middleware/credential-guards.js';
import { API_VERSION } from '../http/api-version.js';
import {
  NOTIFICATION_CATEGORIES,
  applyUnsubscribe,
  getPreferences,
  listNotifications,
  markRead,
  setPreference,
} from '../services/notifications/notification-service.js';

const PreferenceSchema = z.object({
  category: z.enum(NOTIFICATION_CATEGORIES),
  inApp: z.boolean().optional(),
  emailMode: z.enum(['instant', 'digest', 'off']).optional(),
}).refine((v) => v.inApp !== undefined || v.emailMode !== undefined, {
  message: 'Give inApp, emailMode, or both.',
});

function answer(res: Response, status: number, data: unknown): void {
  res.status(status).json({
    success: status < 400,
    ...(status < 400 ? { data } : { error: data }),
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

export function notificationsRouter(): Router {
  const router = Router();

  /** GET /api/v1/notifications?unread=1&page=&perPage= — own bell rows + unread count. */
  router.get('/', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase();
    const unreadOnly = ['1', 'true'].includes(String(req.query.unread ?? ''));
    const page = Number(req.query.page) || 1;
    const perPage = Number(req.query.perPage) || 20;
    const { items, total, unread } = await listNotifications(db, req.userSession!.user.id, { unreadOnly, page, perPage });
    answer(res, 200, { items, total, unread, page, perPage: Math.min(100, Math.max(1, perPage)) });
  });

  /** POST /api/v1/notifications/:id/read — mark one of my notifications read. */
  router.post('/:id/read', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase();
    const marked = await markRead(db, req.userSession!.user.id, String(req.params.id));
    answer(res, 200, { marked });
  });

  /** POST /api/v1/notifications/read-all — mark all of mine read. */
  router.post('/read-all', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase();
    const marked = await markRead(db, req.userSession!.user.id, null);
    answer(res, 200, { marked });
  });

  /** GET /api/v1/notifications/preferences — every category, defaults filled in. */
  router.get('/preferences', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase();
    answer(res, 200, { items: await getPreferences(db, req.userSession!.user.id) });
  });

  /** PUT /api/v1/notifications/preferences { category, inApp?, emailMode? } */
  router.put('/preferences', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const parsed = PreferenceSchema.safeParse(req.body);
    if (!parsed.success) {
      answer(res, 400, {
        code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid notification preference.'), httpStatus: 400,
        details: parsed.error.flatten(),
      });
      return;
    }
    const { db } = getDatabase();
    const { category, ...patch } = parsed.data;
    answer(res, 200, { preference: await setPreference(db, req.userSession!.user.id, category, patch) });
  });

  /**
   * GET /api/v1/notifications/unsubscribe?user=&category=&token=
   * One-click, no login: the HMAC signature is the authority, and the only
   * change it can make is email off for that category.
   */
  router.get('/unsubscribe', async (req: Request, res: Response) => {
    const { db } = getDatabase();
    const ok = await applyUnsubscribe(
      db,
      String(req.query.user ?? ''),
      String(req.query.category ?? ''),
      String(req.query.token ?? ''),
    );
    if (!ok) {
      answer(res, 400, { code: 'VALIDATION_ERROR', message: 'This unsubscribe link is not valid.', httpStatus: 400 });
      return;
    }
    answer(res, 200, { unsubscribed: true, category: String(req.query.category) });
  });

  return router;
}
