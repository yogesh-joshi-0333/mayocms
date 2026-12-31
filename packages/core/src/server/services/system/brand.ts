/**
 * @module services/system/brand.ts
 * @description White-label brand for system email (task 170) and the client
 * layout-lock check (task 171). Both read `site_settings` directly so mail
 * and content saves never depend on the settings route.
 */

import { eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { isLayoutLockedRole, layoutChangeViolation } from '../../../shared/white-label.js';

async function readKeys(db: MayoDB, keys: string[]): Promise<Map<string, string>> {
  const { siteSettings } = schemaFor(db);
  const out = new Map<string, string>();
  for (const key of keys) {
    const rows = await execAll(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
    out.set(key, rows[0]?.value ?? '');
  }
  return out;
}

/**
 * The name system email signs with: the white-label brand first, then the
 * site title. Only a site that never set either still says Mayo.
 */
export async function getBrandName(db: MayoDB): Promise<string> {
  try {
    const map = await readKeys(db, ['brand_name', 'site_title']);
    return map.get('brand_name')?.trim() || map.get('site_title')?.trim() || 'Mayo';
  } catch {
    return 'Mayo';
  }
}

/**
 * Null when this user may save `after` over `before`, otherwise the plain
 * layout-lock message. Roles not named in the setting are never checked.
 */
/** True when this role is named in the layout-lock setting (super-admin never). */
export async function isLayoutLockedRoleInDb(db: MayoDB, roleId: string): Promise<boolean> {
  if (roleId === 'super-admin') return false;
  const map = await readKeys(db, ['layout_locked_roles']);
  return isLayoutLockedRole(roleId, map.get('layout_locked_roles'));
}

export async function layoutLockViolation(
  db: MayoDB,
  roleId: string,
  beforeBlocksJson: string,
  afterBlocks: unknown
): Promise<string | null> {
  if (!(await isLayoutLockedRoleInDb(db, roleId))) return null;
  let before: unknown = [];
  try { before = JSON.parse(beforeBlocksJson) as unknown; } catch { before = []; }
  return layoutChangeViolation(before, afterBlocks);
}
