/**
 * @module routes/customizer.ts
 * @description Live theme customiser API (/api/v1/customizer). The draft lives in memory for the
 * caller's session; `?mayo_preview=1` pages show it to that session only. Publish writes it to
 * site settings and the header menu location; discard drops it.
 */

import { Router, type Request, type Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execGet, execRun, execTransaction } from '../db/async-adapter.js';
import { menus, siteSettings } from '../db/schema.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import {
  clearDraft,
  draftKeyFor,
  readDraft,
  saveDraft,
} from '../services/themes/customizer-preview.js';
import { API_VERSION } from '../http/api-version.js';
import { isValidLogoUrl, LOGO_URL_MESSAGE } from '../../shared/logo-url.js';

// Same limits as PUT /api/v1/settings and the menus API.
const DraftSchema = z
  .object({
    siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
    siteTagline: z.string().trim().max(200),
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Site colour must be a hex colour (e.g. #3b82f6)'),
    logoUrl: z.string().trim().max(500).refine(isValidLogoUrl, LOGO_URL_MESSAGE),
    headerMenuId: z.string().max(64).nullable(),
  })
  .partial()
  .strict();

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: meta() });
}

export function customizerRouter(): Router {
  const router = Router();
  router.use(requirePermission('settings:manage'));

  router.get('/draft', (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: { draft: readDraft(draftKeyFor(req.userSession!)) }, meta: meta() });
  });

  router.put('/draft', async (req: Request, res: Response) => {
    const parsed = DraftSchema.safeParse(req.body);
    if (!parsed.success) {
      fail(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid customiser values.');
      return;
    }
    const draft = parsed.data;
    if (draft.headerMenuId) {
      const { db } = getDatabase();
      if (!(await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.id, draft.headerMenuId))))) {
        fail(res, 400, 'VALIDATION_ERROR', 'That menu no longer exists.');
        return;
      }
    }
    saveDraft(draftKeyFor(req.userSession!), draft);
    res.status(200).json({ success: true, data: { draft }, meta: meta() });
  });

  router.delete('/draft', (req: Request, res: Response) => {
    clearDraft(draftKeyFor(req.userSession!));
    res.status(200).json({ success: true, data: { draft: null }, meta: meta() });
  });

  router.post('/publish', async (req: Request, res: Response) => {
    const key = draftKeyFor(req.userSession!);
    const draft = readDraft(key);
    if (!draft) {
      fail(res, 400, 'NO_DRAFT', 'There are no unsaved changes to publish.');
      return;
    }
    const { db } = getDatabase();
    const nowIso = new Date().toISOString();
    const pairs: Array<[string, string | undefined]> = [
      ['site_title', draft.siteTitle],
      ['site_tagline', draft.siteTagline],
      ['primary_color', draft.primaryColor],
      ['logo_url', draft.logoUrl],
    ];
    if (draft.headerMenuId) {
      if (!(await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.id, draft.headerMenuId))))) {
        fail(res, 400, 'VALIDATION_ERROR', 'That menu no longer exists.');
        return;
      }
    }
    await execTransaction(db, async (tx) => {
      for (const [k, value] of pairs) {
        if (value === undefined) continue;
        await execRun(
          tx
            .insert(siteSettings)
            .values({ key: k, value, isPublic: true, updatedAt: nowIso })
            .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: true, updatedAt: nowIso } })
        );
      }
      if (draft.headerMenuId !== undefined) {
        await execRun(tx.update(menus).set({ location: 'none' }).where(eq(menus.location, 'header')));
        if (draft.headerMenuId) {
          await execRun(
            tx.update(menus).set({ location: 'header', updatedAt: nowIso }).where(eq(menus.id, draft.headerMenuId))
          );
        }
      }
    });
    clearDraft(key);
    publicRouteCache.invalidateAll();
    res.status(200).json({ success: true, data: { published: draft }, meta: meta() });
  });

  return router;
}
