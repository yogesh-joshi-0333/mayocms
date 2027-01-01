/**
 * @module routes/editor-patterns.ts
 * @description Reusable blocks/patterns (task 69): list, save and delete named block
 * lists the editor can insert into any post. Anyone who can write posts may read and
 * insert them; saving or deleting needs posts:update so a contributor cannot change
 * what every author inserts.
 */

import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { API_VERSION } from '../http/api-version.js';
import { requireAnyPermission, requirePermission } from '../middleware/auth.js';
import { createEditorPattern, deleteEditorPattern, listEditorPatterns, updateEditorPattern } from '../services/content/editor-patterns.js';

export function editorPatternsRouter(): Router {
  const router = Router();
  const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });
  const bad = (res: Response, message: string, status = 400) =>
    res.status(status).json({
      success: false,
      error: { code: status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR', message, httpStatus: status },
      meta: meta(),
    });

  // GET /api/v1/editor-patterns — saved reusable block patterns.
  router.get('/', requireAnyPermission(['posts:create', 'posts:update']), async (_req: Request, res: Response) => {
    const patterns = await listEditorPatterns(getDatabase().db);
    return res.status(200).json({ success: true, data: { items: patterns }, meta: meta() });
  });

  // POST /api/v1/editor-patterns — save { name, blocks } as a reusable pattern.
  router.post('/', requirePermission('posts:update'), async (req: Request, res: Response) => {
    try {
      const pattern = await createEditorPattern(getDatabase().db, req.body ?? {}, req.userSession?.user.id ?? null);
      return res.status(201).json({ success: true, data: { pattern }, meta: meta() });
    } catch (err) {
      return bad(res, err instanceof Error ? err.message : 'The pattern could not be saved.');
    }
  });

  // PATCH /api/v1/editor-patterns/:id — rename a pattern and/or replace its blocks.
  router.patch('/:id', requirePermission('posts:update'), async (req: Request, res: Response) => {
    try {
      const pattern = await updateEditorPattern(getDatabase().db, String(req.params.id), req.body ?? {});
      if (!pattern) return bad(res, 'Pattern not found.', 404);
      return res.status(200).json({ success: true, data: { pattern }, meta: meta() });
    } catch (err) {
      return bad(res, err instanceof Error ? err.message : 'The pattern could not be saved.');
    }
  });

  // DELETE /api/v1/editor-patterns/:id — delete a saved pattern.
  router.delete('/:id', requirePermission('posts:update'), async (req: Request, res: Response) => {
    const removed = await deleteEditorPattern(getDatabase().db, String(req.params.id));
    if (!removed) return bad(res, 'Pattern not found.', 404);
    return res.status(200).json({ success: true, data: { deleted: true }, meta: meta() });
  });

  return router;
}
