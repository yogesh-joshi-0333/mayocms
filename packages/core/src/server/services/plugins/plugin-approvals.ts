/**
 * @module services/plugins/plugin-approvals.ts
 * @description The permissions an administrator approved when a plugin was switched on. A plugin whose
 * plugin.json asks for more than that does not start (a copied folder or a changed file cannot widen
 * its own rights); it stays off and a notice says which permissions are new.
 *
 * Sites updated from an older version have no record: for them the present permissions count as
 * approved once, so plugins that are active keep running.
 */

import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { schemaFor } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';

const approvedKey = (slug: string) => `plugin_approved_permissions:${slug}`;
const noticeKey = (slug: string) => `plugin_permission_notice:${slug}`;

async function readSetting(db: MayoDB, key: string): Promise<string | null> {
  const { siteSettings } = schemaFor(db);
  return (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key))))?.value ?? null;
}

async function writeSetting(db: MayoDB, key: string, value: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const updatedAt = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt } })
  );
}

async function deleteSetting(db: MayoDB, key: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
}

export async function getApprovedPermissions(db: MayoDB, slug: string): Promise<string[] | null> {
  const raw = await readSetting(db, approvedKey(slug));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

/** Called when an administrator switches a plugin on with the permission screen. Clears an old notice. */
export async function rememberApprovedPermissions(db: MayoDB, slug: string, permissions: string[]): Promise<void> {
  await writeSetting(db, approvedKey(slug), JSON.stringify([...new Set(permissions)].sort()));
  await deleteSetting(db, noticeKey(slug));
}

export async function getPermissionNotice(db: MayoDB, slug: string): Promise<string | null> {
  return readSetting(db, noticeKey(slug));
}

/** Forgets the record and the notice (the plugin is deleted). */
export async function forgetApprovedPermissions(db: MayoDB, slug: string): Promise<void> {
  await deleteSetting(db, approvedKey(slug));
  await deleteSetting(db, noticeKey(slug));
}

/**
 * May this plugin start with the permissions of its plugin.json? Built-in plugins always may.
 * Without a record the present permissions are adopted as approved (once).
 */
export async function checkApprovedPermissions(
  db: MayoDB,
  plugin: { isBuiltin: boolean; manifest: { slug: string; permissions?: string[] } }
): Promise<{ ok: boolean; extra: string[] }> {
  if (plugin.isBuiltin) return { ok: true, extra: [] };
  const slug = plugin.manifest.slug;
  const requested = plugin.manifest.permissions ?? [];
  const approved = await getApprovedPermissions(db, slug);
  if (approved === null) {
    await writeSetting(db, approvedKey(slug), JSON.stringify([...new Set(requested)].sort()));
    return { ok: true, extra: [] };
  }
  const allowed = new Set(approved);
  const extra = requested.filter((p) => !allowed.has(p));
  if (extra.length === 0) return { ok: true, extra: [] };
  await writeSetting(
    db,
    noticeKey(slug),
    `This plugin now asks for more permissions than you approved (${extra.join(', ')}), so it was switched off. Open it in Plugins and approve them to switch it on.`
  );
  return { ok: false, extra };
}
