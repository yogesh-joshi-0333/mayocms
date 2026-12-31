/**
 * @module services/content/menu-meta.ts
 * @description Menu description + auto-add flag, stored as JSON rows in
 * `site_settings` under `menu_meta:<menuId>` (like content-lifecycle state)
 * so no migration is needed and SQLite/PostgreSQL/MySQL behave the same.
 * Auto-add mirrors WordPress: when a top-level page is published, menus that
 * opted in gain it as a top-level page link (once, capped at the menu limit).
 */

import { eq, like } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

export interface MenuMeta {
  description: string;
  autoAdd: boolean;
}

export const MENU_ITEMS_MAX = 200;
const metaKey = (menuId: string) => `menu_meta:${menuId}`;
const EMPTY: MenuMeta = { description: '', autoAdd: false };

function parseMeta(value: string | null | undefined): MenuMeta {
  if (!value) return { ...EMPTY };
  try {
    const parsed = JSON.parse(value) as Partial<MenuMeta>;
    return {
      description: typeof parsed.description === 'string' ? parsed.description.slice(0, 500) : '',
      autoAdd: parsed.autoAdd === true,
    };
  } catch {
    return { ...EMPTY };
  }
}

export async function getMenuMeta(db: MayoDB, menuId: string): Promise<MenuMeta> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, metaKey(menuId))));
  return parseMeta(row?.value);
}

/** Meta for many menus in one read, keyed by menu id (missing = defaults). */
export async function getMenuMetas(db: MayoDB, menuIds: string[]): Promise<Map<string, MenuMeta>> {
  const metas = new Map<string, MenuMeta>();
  if (menuIds.length === 0) return metas;
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings).where(like(siteSettings.key, 'menu_meta:%')));
  for (const row of rows) {
    const menuId = row.key.slice('menu_meta:'.length);
    if (menuIds.includes(menuId)) metas.set(menuId, parseMeta(row.value));
  }
  return metas;
}

export async function setMenuMeta(db: MayoDB, menuId: string, meta: MenuMeta): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const text = JSON.stringify({ description: meta.description.slice(0, 500), autoAdd: meta.autoAdd === true });
  await execRun(
    db.insert(siteSettings).values({ key: metaKey(menuId), value: text, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: text } })
  );
}

export async function deleteMenuMeta(db: MayoDB, menuId: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, metaKey(menuId))));
}

interface StoredMenuItem {
  id: string;
  label: string;
  type?: string;
  url: string;
  refId?: string;
  parentId?: string | null;
}

/**
 * Adds a newly published top-level page to every auto-add menu that does not
 * already link to it. Returns how many menus gained the page. Callers decide
 * eligibility (page type, published transition, top-level, public) and drop
 * the public route cache when this returns more than zero.
 */
export async function applyMenuAutoAdd(db: MayoDB, page: { id: string; title: string }): Promise<number> {
  const { menus } = schemaFor(db);
  const rows = await execAll(db.select().from(menus));
  if (rows.length === 0) return 0;
  const metas = await getMenuMetas(db, rows.map((r) => r.id));
  let added = 0;
  for (const row of rows) {
    if (!metas.get(row.id)?.autoAdd) continue;
    let items: StoredMenuItem[] = [];
    try {
      items = JSON.parse(row.itemsJson) as StoredMenuItem[];
    } catch {
      continue; // A corrupt item list is the menu editor's problem, not the publisher's.
    }
    if (!Array.isArray(items) || items.length >= MENU_ITEMS_MAX) continue;
    if (items.some((i) => i.type === 'page' && i.refId === page.id)) continue;
    items.push({
      id: `auto-${page.id}`.slice(0, 64),
      label: page.title.trim().slice(0, 80) || 'Page',
      type: 'page',
      url: '',
      refId: page.id,
      parentId: null,
    });
    await execRun(
      db.update(menus)
        .set({ itemsJson: JSON.stringify(items), updatedAt: new Date().toISOString() })
        .where(eq(menus.id, row.id))
    );
    added += 1;
  }
  return added;
}
