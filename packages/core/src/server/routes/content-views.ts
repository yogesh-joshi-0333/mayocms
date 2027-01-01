/**
 * @module routes/content-views.ts
 * @description Saved content-list views (task 56): each signed-in writer keeps
 * their own named filter sets per post type. Anyone who can write posts may
 * keep views; a view is only ever visible to its owner.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { API_VERSION } from '../http/api-version.js';
import { requireAnyPermission } from '../middleware/auth.js';
import {
  SavedViewValidationError,
  createSavedView,
  deleteSavedView,
  listSavedViews,
  updateSavedView,
} from '../services/content/content-saved-views.js';

export function contentViewsRouter(): Router {
  const router = Router();
  const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });
  const bad = (res: Response, message: string, status = 400) =>
    res.status(status).json({
      success: false,
      error: { code: status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR', message, httpStatus: status },
      meta: meta(),
    });
  const mayWrite = requireAnyPermission(['posts:create', 'posts:update']);

  // GET /api/v1/content-views — my saved list views, optionally ?postType=post.
  router.get('/', mayWrite, async (req: Request, res: Response) => {
    const postType = typeof req.query.postType === 'string' && req.query.postType.trim() ? req.query.postType.trim() : undefined;
    const items = await listSavedViews(getDatabase().db, req.userSession!.user.id, postType);
    return res.status(200).json({ success: true, data: { items }, meta: meta() });
  });

  // POST /api/v1/content-views — save { name, postType, query } as a view.
  router.post('/', mayWrite, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const view = await createSavedView(getDatabase().db, req.userSession!.user.id, req.body ?? {});
      return res.status(201).json({ success: true, data: { view }, meta: meta() });
    } catch (err) {
      // Only a validation refusal is the client's to read; a database or
      // other server fault goes to the error handler, detail and all.
      if (err instanceof SavedViewValidationError) return bad(res, err.message);
      return next(err);
    }
  });

  // PATCH /api/v1/content-views/:id — rename a view and/or replace its filters.
  router.patch('/:id', mayWrite, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const view = await updateSavedView(getDatabase().db, req.userSession!.user.id, String(req.params.id), req.body ?? {});
      if (!view) return bad(res, 'View not found.', 404);
      return res.status(200).json({ success: true, data: { view }, meta: meta() });
    } catch (err) {
      // Only a validation refusal is the client's to read; a database or
      // other server fault goes to the error handler, detail and all.
      if (err instanceof SavedViewValidationError) return bad(res, err.message);
      return next(err);
    }
  });

  // DELETE /api/v1/content-views/:id — delete one of my views.
  router.delete('/:id', mayWrite, async (req: Request, res: Response) => {
    const removed = await deleteSavedView(getDatabase().db, req.userSession!.user.id, String(req.params.id));
    if (!removed) return bad(res, 'View not found.', 404);
    return res.status(200).json({ success: true, data: { deleted: true }, meta: meta() });
  });

  return router;
}
