/**
 * @module routes/menus.ts
 * @description WordPress-equivalent Navigation Menu Builder API (/api/v1/menus).
 */

import { randomUUID } from 'node:crypto';
import { sanitizeHref } from '../services/content/tiptap-html.js';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../db/async-adapter.js';
import { menus } from '../db/schema.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { slugifyText } from '../services/slugify.js';

const MenuItemSchema = z
  .object({
    id: z.string().min(1).max(64),
    label: z.string().trim().min(1).max(80),
    /** custom = typed URL; page/post = link to that content, URL resolved when the site renders. */
    type: z.enum(['custom', 'page', 'post']).default('custom'),
    url: z.string().trim().max(300).default(''),
    refId: z.string().max(64).optional(),
    /** Id of the top-level item this one sits under (one submenu level). */
    parentId: z.string().max(64).nullish(),
  })
  .refine((i) => i.type !== 'custom' || sanitizeHref(i.url) !== '#' || i.url === '#', {
    message: 'Menu links must be http(s), mailto:, tel:, # or a site path.',
  })
  .refine((i) => (i.type === 'custom' ? i.url.length > 0 : Boolean(i.refId)), {
    message: 'Custom links need a URL; page/post links need the selected item.',
  });

const UpsertMenuSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    location: z.enum(['header', 'footer', 'none']).default('none'),
    items: z.array(MenuItemSchema).max(200).default([]),
  })
  .refine(
    (m) => {
      const byId = new Map(m.items.map((i) => [i.id, i]));
      if (byId.size !== m.items.length) return false;
      // A parent must exist and be top-level itself (submenus are one level deep).
      return m.items.every((i) => !i.parentId || (i.parentId !== i.id && byId.get(i.parentId)?.parentId == null && byId.has(i.parentId)));
    },
    { message: 'Menu items need unique ids, and a submenu item must sit under a top-level item.' }
  );

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

export function menusRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('posts:read'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(menus));
    const items = rows.map((m) => ({
      id: m.id,
      name: m.name,
      slug: m.slug,
      location: m.location,
      items: JSON.parse(m.itemsJson) as Array<z.infer<typeof MenuItemSchema>>,
      updatedAt: m.updatedAt,
    }));

    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.post('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const parsed = UpsertMenuSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid menu payload.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const id = randomUUID();
    const slug =
      slugifyText(parsed.data.name, 200) || `menu-${Date.now()}`;
    const nowIso = new Date().toISOString();

    await execTransaction(db, async (tx) => {
      if (parsed.data.location !== 'none') {
        await execRun(tx.update(menus)
          .set({ location: 'none' })
          .where(eq(menus.location, parsed.data.location)));
      }

      await execRun(tx.insert(menus)
        .values({
          id,
          name: parsed.data.name,
          slug: `${slug}-${Date.now().toString(36)}`,
          location: parsed.data.location,
          itemsJson: JSON.stringify(parsed.data.items),
          updatedAt: nowIso,
        }));
    });

    publicRouteCache.invalidateAll();
    res.status(201).json({
      success: true,
      data: { id, name: parsed.data.name, location: parsed.data.location, items: parsed.data.items },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  router.put('/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const parsed = UpsertMenuSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid menu update.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const nowIso = new Date().toISOString();

    const found = await execTransaction(db, async (tx) => {
      if (!(await execGet(tx.select({ id: menus.id }).from(menus).where(eq(menus.id, id))))) return false;
      if (parsed.data.location !== 'none') {
        await execRun(tx.update(menus)
          .set({ location: 'none' })
          .where(eq(menus.location, parsed.data.location)));
      }

      await execRun(tx.update(menus)
        .set({
          name: parsed.data.name,
          location: parsed.data.location,
          itemsJson: JSON.stringify(parsed.data.items),
          updatedAt: nowIso,
        })
        .where(eq(menus.id, id)));
      return true;
    });
    if (!found) {
      res.status(404).json({
        success: false,
        error: { code: 'MENU_NOT_FOUND', message: 'This menu does not exist.', httpStatus: 404 },
        meta: { timestamp: nowIso, version: API_VERSION },
      });
      return;
    }

    publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { id, name: parsed.data.name, location: parsed.data.location, items: parsed.data.items },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  router.delete('/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    await execRun(db.delete(menus).where(eq(menus.id, id)));
    publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { deletedId: id },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
