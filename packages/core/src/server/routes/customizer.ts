/**
 * @module routes/customizer.ts
 * @description Live theme customiser API (/api/v1/customizer). The draft lives in memory for the
 * caller's session; `?mayo_preview=1` pages show it to that session only. Publish writes it to
 * site settings and the header menu location; discard drops it.
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { Router, type Request, type Response } from 'express';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../db/async-adapter.js';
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
import { unexpectedInput, type InputIssue } from '../http/unexpected-input.js';
import { FONT_FAMILY_KEYS, isFontFamilyKey } from '../../shared/fonts.js';
import { UI_BUTTONS, UI_CORNERS, UI_SPACING, readUiTokens } from '../../shared/ui-tokens.js';
import { isValidLogoUrl, LOGO_URL_MESSAGE } from '../../shared/logo-url.js';

// Same limits as PUT /api/v1/settings and the menus API.
const DraftSchema = z
  .object({
    siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
    siteTagline: z.string().trim().max(200),
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Site colour must be a hex colour (e.g. #3b82f6)'),
    logoUrl: z.string().trim().max(500).refine(isValidLogoUrl, LOGO_URL_MESSAGE),
    headerMenuId: z.string().max(64).nullable(),
    uiCorners: z.enum(Object.keys(UI_CORNERS) as [keyof typeof UI_CORNERS]),
    uiButtons: z.enum(Object.keys(UI_BUTTONS) as [keyof typeof UI_BUTTONS]),
    uiSpacing: z.enum(Object.keys(UI_SPACING) as [keyof typeof UI_SPACING]),
    fontFamily: z.enum(FONT_FAMILY_KEYS),
  })
  .partial()
  .strict();

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

function fail(res: Response, status: number, code: string, message: string, details?: InputIssue[]): void {
  res.status(status).json({
    success: false,
    error: { code, message, ...(details ? { details } : {}), httpStatus: status },
    meta: meta(),
  });
}

/** True (and answered 400) when the request carries input this route does not declare. */
function refused(req: Request, res: Response, bodyKeys?: string[] | 'none'): boolean {
  const issues = unexpectedInput(req, { bodyKeys });
  if (!issues.length) return false;
  fail(res, 400, 'VALIDATION_ERROR', issues[0]!.message, issues);
  return true;
}

export function customizerRouter(): Router {
  const router = Router();
  router.use(requirePermission('settings:manage'));
  // Every answer carries this session's unpublished draft (or what it published): never shared-cached.
  router.use((_req: Request, res: Response, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/draft', async (req: Request, res: Response) => {
    if (refused(req, res)) return;
    const { db } = getDatabase();
    const rows = await execAll(db.select().from(siteSettings).where(inArray(siteSettings.key, ['ui_corners', 'ui_buttons', 'ui_spacing', 'font_family'])));
    const fontRow = rows.find((r) => r.key === 'font_family');
    const saved = readUiTokens(Object.fromEntries(rows.map((r) => [r.key, r.value])));
    res.status(200).json({ success: true, data: { draft: readDraft(draftKeyFor(req.userSession!)), saved: { uiCorners: saved.corners, uiButtons: saved.buttons, uiSpacing: saved.spacing, fontFamily: isFontFamilyKey(fontRow?.value) ? fontRow.value : 'system' } }, meta: meta() });
  });

  router.put('/draft', async (req: Request, res: Response) => {
    if (refused(req, res)) return;
    const parsed = DraftSchema.safeParse(req.body);
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => ({ path: i.path.join('.') || 'body', message: i.message }));
      fail(res, 400, 'VALIDATION_ERROR', plainValidationMessage(parsed.error.issues, 'Invalid customiser values.'), details);
      return;
    }
    const draft = parsed.data;
    if (Object.keys(draft).length === 0) {
      // An empty draft would publish nothing yet report success; refuse it instead.
      fail(res, 400, 'VALIDATION_ERROR', 'Send at least one customiser value.', [
        { path: 'body', message: 'Send at least one customiser value.' },
      ]);
      return;
    }
    if (draft.headerMenuId) {
      const { db } = getDatabase();
      if (!(await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.id, draft.headerMenuId))))) {
        fail(res, 400, 'VALIDATION_ERROR', 'That menu no longer exists.', [
          { path: 'headerMenuId', message: 'That menu no longer exists.' },
        ]);
        return;
      }
    }
    saveDraft(draftKeyFor(req.userSession!), draft);
    res.status(200).json({ success: true, data: { draft }, meta: meta() });
  });

  router.delete('/draft', (req: Request, res: Response) => {
    if (refused(req, res, 'none')) return;
    clearDraft(draftKeyFor(req.userSession!));
    res.status(200).json({ success: true, data: { draft: null }, meta: meta() });
  });

  router.post('/publish', async (req: Request, res: Response) => {
    if (refused(req, res, 'none')) return;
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
      ['ui_corners', draft.uiCorners],
      ['ui_buttons', draft.uiButtons],
      ['ui_spacing', draft.uiSpacing],
      ['font_family', draft.fontFamily],
    ];
    if (draft.headerMenuId) {
      if (!(await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.id, draft.headerMenuId))))) {
        fail(res, 400, 'VALIDATION_ERROR', 'That menu no longer exists.', [
          { path: 'headerMenuId', message: 'That menu no longer exists.' },
        ]);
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
