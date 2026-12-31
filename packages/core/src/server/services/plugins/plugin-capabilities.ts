/**
 * @module services/plugins/plugin-capabilities.ts
 * @description Plugin capabilities (Plugin Platform v2, P1-6): `"capabilities"` in plugin.json become
 * real RBAC permissions named `<plugin-slug>:<name>` (e.g. `help-desk:manage`). They show up in the
 * roles editor, and work in route `auth` and admin menu/page `capability`.
 *
 * Safety: a plugin never takes over a permission it did not create (a plugin called "posts" cannot
 * grant `posts:create`). Ownership is recorded in site_settings `plugin_capabilities:<slug>`.
 * Default roles are granted only when a capability is first created, so an admin's later changes
 * in the roles editor are kept across updates and reactivation.
 */

import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

export const CapabilitySchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/, 'Capability names use lowercase letters, numbers, - and _.'),
  description: z.string().trim().min(1).max(200),
  /** Roles that get it when it is first created (existing roles only), e.g. ["admin", "editor"]. */
  roles: z
    .array(z.string().regex(/^[a-z0-9_-]{1,64}$/))
    .max(20)
    .optional()
    .default([])
    .refine((r) => new Set(r).size === r.length, 'Default roles must be unique.'),
});
export type PluginCapability = z.infer<typeof CapabilitySchema>;

export const CapabilitiesSchema = z
  .array(CapabilitySchema)
  .max(30)
  .refine((caps) => new Set(caps.map((c) => c.name)).size === caps.length, 'Capability names must be unique.');

export const capabilityId = (pluginSlug: string, name: string) => `${pluginSlug}:${name}`;
const ownershipKey = (pluginSlug: string) => `plugin_capabilities:${pluginSlug}`;

export class PluginCapabilityError extends Error {
  readonly code = 'CAPABILITY_CONFLICT';
  readonly httpStatus = 409;
}

const CAPABILITY_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

export async function ownedPluginCapabilities(db: MayoDB, pluginSlug: string): Promise<string[]> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, ownershipKey(pluginSlug))));
  try {
    const list = JSON.parse(row?.value ?? '[]') as unknown;
    if (!Array.isArray(list)) return [];
    // The record is only ever trusted for this plugin's own names: a damaged or
    // imported record naming a core permission (posts:create) must not make
    // uninstall delete it, nor make sync treat it as already owned.
    const prefix = `${pluginSlug}:`;
    return [
      ...new Set(
        list.filter(
          (x): x is string => typeof x === 'string' && x.startsWith(prefix) && CAPABILITY_NAME.test(x.slice(prefix.length))
        )
      ),
    ];
  } catch {
    return [];
  }
}

async function saveOwned(db: MayoDB, pluginSlug: string, ids: string[]): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const key = ownershipKey(pluginSlug);
  if (ids.length === 0) {
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
    return;
  }
  const value = JSON.stringify(ids);
  const now = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt: now }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: now } })
  );
}

async function removePermissions(db: MayoDB, ids: string[]): Promise<void> {
  const { permissions, rolePermissions } = schemaFor(db);
  if (ids.length === 0) return;
  await execRun(db.delete(rolePermissions).where(inArray(rolePermissions.permissionId, ids)));
  await execRun(db.delete(permissions).where(inArray(permissions.id, ids)));
}

/**
 * Creates new capabilities (granting their default roles), updates descriptions, and removes the
 * plugin's capabilities it no longer declares. Throws PluginCapabilityError before changing anything
 * if a declared capability already exists and belongs to someone else.
 */
export async function syncPluginCapabilities(db: MayoDB, pluginSlug: string, caps: PluginCapability[]): Promise<{ created: string[]; removed: string[] }> {
  const { permissions, rolePermissions, roles } = schemaFor(db);
  const mine = new Set(await ownedPluginCapabilities(db, pluginSlug));
  const wanted = caps.map((c) => ({ ...c, id: capabilityId(pluginSlug, c.name) }));
  const ids = wanted.map((c) => c.id);
  const existing = ids.length ? await execAll(db.select({ id: permissions.id }).from(permissions).where(inArray(permissions.id, ids))) : [];
  const taken = existing.map((p) => p.id).filter((id) => !mine.has(id));
  if (taken.length > 0) {
    throw new PluginCapabilityError(`Capability ${taken.join(', ')} already exists and does not belong to this plugin.`);
  }

  const existingIds = new Set(existing.map((p) => p.id));
  const roleIds = new Set((await execAll(db.select({ id: roles.id }).from(roles))).map((r) => r.id));
  const created: string[] = [];
  // Record each new capability as soon as it exists: if a later one fails, the
  // retry recognises the ones already created instead of calling them taken.
  const recorded = new Set(mine);
  for (const cap of wanted) {
    if (existingIds.has(cap.id)) {
      await execRun(db.update(permissions).set({ description: cap.description }).where(eq(permissions.id, cap.id)));
      continue;
    }
    await execRun(db.insert(permissions).values({ id: cap.id, description: cap.description }));
    recorded.add(cap.id);
    await saveOwned(db, pluginSlug, [...recorded]);
    for (const role of new Set(cap.roles)) {
      if (roleIds.has(role)) await execRun(db.insert(rolePermissions).values({ roleId: role, permissionId: cap.id }));
    }
    created.push(cap.id);
  }

  const removed = [...mine].filter((id) => !ids.includes(id));
  await removePermissions(db, removed);
  await saveOwned(db, pluginSlug, ids);
  return { created, removed };
}

/** Removes every capability the plugin created (on uninstall). */
export async function removePluginCapabilities(db: MayoDB, pluginSlug: string): Promise<string[]> {
  const ids = await ownedPluginCapabilities(db, pluginSlug);
  await removePermissions(db, ids);
  await saveOwned(db, pluginSlug, []);
  return ids;
}
