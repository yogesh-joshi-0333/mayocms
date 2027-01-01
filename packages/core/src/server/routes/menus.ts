/**
 * @module routes/menus.ts
 * @description WordPress-equivalent Navigation Menu Builder API (/api/v1/menus).
 */

import { plainValidationMessage } from '../http/validation-message.js';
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
import { pageParams, paginate, sendError, setPaginationLinks } from '../http/respond.js';
import { slugifyText } from '../services/slugify.js';
import { applyFields, parseListQuery, sendListQueryError } from '../http/list-query.js';
import { answerNotModified, etagOf, ifMatchFailed } from '../http/etag.js';
import { deleteMenuMeta, getMenuMeta, getMenuMetas, setMenuMeta } from '../services/content/menu-meta.js';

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
  .refine((i) => (i.type === 'custom' ? i.url.length > 0 : Boolean(i.refId)), {
    message: 'Custom links need a URL; page/post links need the selected item.',
  })
  .refine((i) => i.type !== 'custom' || sanitizeHref(i.url) !== '#' || i.url === '#', {
    message: 'Menu links must be http(s), mailto:, tel:, # or a site path.',
  });

/** Names the item that is wrong: a menu can hold up to 200 of them. */
function menuProblem(issues: readonly z.ZodIssue[], fallback: string): string {
  const [where, index] = issues[0]?.path ?? [];
  const item = where === 'items' && typeof index === 'number' ? `Menu item ${index + 1}: ` : '';
  return item + plainValidationMessage(issues, fallback);
}

const UpsertMenuSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    location: z.enum(['header', 'footer', 'none']).default('none'),
    items: z.array(MenuItemSchema).max(200).default([]),
    /** Stored beside the menu (menu-meta service); omitted on update = keep. */
    description: z.string().trim().max(500).optional(),
    /** Add new top-level published pages to this menu automatically. */
    autoAdd: z.boolean().optional(),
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

  const menuDto = (m: { id: string; name: string; slug: string; location: string; itemsJson: string; updatedAt: string }) => ({
    id: m.id,
    name: m.name,
    slug: m.slug,
    location: m.location,
    items: JSON.parse(m.itemsJson) as Array<z.infer<typeof MenuItemSchema>>,
    updatedAt: m.updatedAt,
  });

  router.get('/', requirePermission('posts:read'), async (req: Request, res: Response) => {
    let q;
    try {
      q = parseListQuery(req.query as Record<string, unknown>, {
        sorts: ['name', 'slug', 'updatedAt'],
        defaultSort: 'name',
        fields: ['id', 'name', 'slug', 'location', 'items', 'updatedAt'],
      });
    } catch (err) {
      if (sendListQueryError(res, err)) return;
      throw err;
    }
    // Config/picker list: strict page/limit (400 on junk, capped at 500,
    // default 500) like the other picker lists; sort/fields stay as parsed.
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) {
      sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(menus));
    const metas = await getMenuMetas(db, rows.map((m) => m.id));
    const items = rows.map((m) => ({
      id: m.id,
      name: m.name,
      slug: m.slug,
      location: m.location,
      items: JSON.parse(m.itemsJson) as Array<z.infer<typeof MenuItemSchema>>,
      description: metas.get(m.id)?.description ?? '',
      autoAdd: metas.get(m.id)?.autoAdd ?? false,
      updatedAt: m.updatedAt,
    }));

    const key = q.sort as 'name' | 'slug' | 'updatedAt';
    items.sort((a, b) => {
      const cmp = String(a[key]).localeCompare(String(b[key])) || a.id.localeCompare(b.id);
      return q.order === 'desc' ? -cmp : cmp;
    });
    const { items: pageItems, pagination } = paginate(items, params);
    setPaginationLinks(req, res, pagination);
    res.status(200).json({
      success: true,
      data: { items: applyFields(pageItems as unknown as Array<Record<string, unknown>>, q.fields) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination },
    });
  });

  /** GET /api/v1/menus/:id — one menu, ETag/304 (task 141). */
  router.get('/:id', requirePermission('posts:read'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const row = await execGet(db.select().from(menus).where(eq(menus.id, String(req.params.id))));
    if (!row) {
      res.status(404).json({ success: false, error: { code: 'MENU_NOT_FOUND', message: 'This menu does not exist.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const item = menuDto(row);
    if (answerNotModified(req, res, item)) return;
    res.status(200).json({ success: true, data: { item }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.post('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const parsed = UpsertMenuSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: menuProblem(parsed.error.issues, 'Invalid menu payload.'), httpStatus: 400 },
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

    const meta = { description: parsed.data.description ?? '', autoAdd: parsed.data.autoAdd ?? false };
    await setMenuMeta(db, id, meta);
    publicRouteCache.invalidateAll();
    res.status(201).json({
      success: true,
      data: { id, name: parsed.data.name, location: parsed.data.location, items: parsed.data.items, ...meta },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  router.put('/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const parsed = UpsertMenuSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: menuProblem(parsed.error.issues, 'Invalid menu update.'), httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const nowIso = new Date().toISOString();
    if (req.header('if-match') !== undefined) {
      const row = await execGet(db.select().from(menus).where(eq(menus.id, id)));
      if (!row) {
        res.status(404).json({ success: false, error: { code: 'MENU_NOT_FOUND', message: 'This menu does not exist.', httpStatus: 404 }, meta: { timestamp: nowIso, version: API_VERSION } });
        return;
      }
      const current = menuDto(row);
      if (ifMatchFailed(req, current)) {
        res.set('ETag', etagOf(current));
        res.status(412).json({ success: false, error: { code: 'PRECONDITION_FAILED', message: 'This menu changed since you loaded it. Reload and try again.', httpStatus: 412 }, meta: { timestamp: nowIso, version: API_VERSION } });
        return;
      }
    }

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

    const existingMeta = await getMenuMeta(db, id);
    const meta = {
      description: parsed.data.description ?? existingMeta.description,
      autoAdd: parsed.data.autoAdd ?? existingMeta.autoAdd,
    };
    await setMenuMeta(db, id, meta);
    publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { id, name: parsed.data.name, location: parsed.data.location, items: parsed.data.items, ...meta },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /** POST /api/v1/menus/:id/duplicate: a copy with the same items, assigned to no location. */
  router.post('/:id/duplicate', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const src = await execGet(db.select().from(menus).where(eq(menus.id, id)));
    const nowIso = new Date().toISOString();
    if (!src) {
      res.status(404).json({
        success: false,
        error: { code: 'MENU_NOT_FOUND', message: 'This menu does not exist.', httpStatus: 404 },
        meta: { timestamp: nowIso, version: API_VERSION },
      });
      return;
    }
    const copyId = randomUUID();
    const name = `${src.name} copy`.slice(0, 80);
    const slug = `${slugifyText(name, 200) || 'menu'}-${Date.now().toString(36)}`;
    await execRun(db.insert(menus).values({
      id: copyId,
      name,
      slug,
      location: 'none',
      itemsJson: src.itemsJson,
      updatedAt: nowIso,
    }));
    res.status(201).json({
      success: true,
      data: { id: copyId, name, location: 'none', items: JSON.parse(src.itemsJson) as unknown[] },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  router.delete('/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const existing = await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.id, id)));
    if (!existing) {
      res.status(404).json({
        success: false,
        error: { code: 'MENU_NOT_FOUND', message: 'This menu does not exist.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    await execRun(db.delete(menus).where(eq(menus.id, id)));
    await deleteMenuMeta(db, id);
    publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { deletedId: id },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
