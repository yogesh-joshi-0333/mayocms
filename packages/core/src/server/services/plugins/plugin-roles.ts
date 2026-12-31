/**
 * @module services/plugins/plugin-roles.ts
 * @description Plugin roles (Plugin Platform v2, P1-6): `"roles"` in plugin.json, e.g. a shop's
 * "customer" or an LMS's "student". The role id is `<plugin-slug>-<name>` (`lms-student`).
 *
 * Safety: a plugin role may only hold the plugin's own capabilities (`<slug>:*`) and what the
 * built-in subscriber role has, so it is never more powerful than "subscriber + this plugin".
 * Plugins move users only between subscriber and their own roles (`ctx.users.setRole`, permission
 * `users:roles:own`), never to or from any other role. Ownership is recorded in site_settings
 * `plugin_roles:<slug>`; a plugin never takes over an existing role. Permissions are set when the
 * role is first created; later the roles editor decides (within the same limits on activation).
 */

import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { ownedPluginCapabilities } from './plugin-capabilities.js';

export const PluginRoleSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Role names use lowercase letters, numbers and -.'),
  label: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).optional(),
  capabilities: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9_:.\/-]{0,99}$/i, 'Capability names are permission names such as "shop:manage".'))
    .max(50)
    .optional()
    .default([])
    .refine((c) => new Set(c).size === c.length, 'Capabilities must be unique.'),
});
export type PluginRole = z.infer<typeof PluginRoleSchema>;

export const PluginRolesSchema = z
  .array(PluginRoleSchema)
  .max(10)
  .refine((r) => new Set(r.map((x) => x.name)).size === r.length, 'Role names must be unique.');

/** The lowest built-in role: users leave a plugin role for this one. */
export const FALLBACK_ROLE = 'subscriber';

export const pluginRoleId = (pluginSlug: string, name: string) => `${pluginSlug}-${name}`;
const ownershipKey = (pluginSlug: string) => `plugin_roles:${pluginSlug}`;

export class PluginRoleError extends Error {
  constructor(
    public readonly code: 'ROLE_CONFLICT' | 'ROLE_CAPABILITY_NOT_ALLOWED' | 'ROLE_CHANGE_FORBIDDEN',
    message: string,
    public readonly httpStatus = 409
  ) {
    super(message);
  }
}

const ROLE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
/** Built-in roles a plugin can never own, whatever a damaged record says. */
const SYSTEM_ROLES = new Set(['super-admin', 'admin', 'editor', 'author', 'contributor', 'subscriber']);

export async function ownedPluginRoles(db: MayoDB, pluginSlug: string): Promise<string[]> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, ownershipKey(pluginSlug))));
  try {
    const list = JSON.parse(row?.value ?? '[]') as unknown;
    if (!Array.isArray(list)) return [];
    // Only this plugin's own role ids are trusted: a damaged or imported record
    // naming "admin" must not make uninstall move its users and delete the role.
    const prefix = `${pluginSlug}-`;
    return [
      ...new Set(
        list.filter(
          (x): x is string =>
            typeof x === 'string' && !SYSTEM_ROLES.has(x) && x.startsWith(prefix) && ROLE_NAME.test(x.slice(prefix.length))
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

async function subscriberPermissions(db: MayoDB): Promise<Set<string>> {
  const { rolePermissions } = schemaFor(db);
  const rows = await execAll(db.select({ id: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, FALLBACK_ROLE)));
  return new Set(rows.map((r) => r.id));
}

/** Capabilities a plugin role may hold: the plugin's own (`<slug>:…`) and the subscriber's. */
async function allowedFor(db: MayoDB, pluginSlug: string): Promise<(perm: string) => boolean> {
  const base = await subscriberPermissions(db);
  // Only capabilities this plugin actually created: the slug prefix alone is not enough, or a plugin
  // named "payments" could put the core permission payments:manage into its own role.
  const own = new Set(await ownedPluginCapabilities(db, pluginSlug));
  return (perm) => own.has(perm) || base.has(perm);
}

/** Moves users out of the given roles (to subscriber), then deletes the roles. */
async function removeRoles(db: MayoDB, ids: string[]): Promise<void> {
  const { rolePermissions, roles, users } = schemaFor(db);
  if (ids.length === 0) return;
  await execRun(db.update(users).set({ roleId: FALLBACK_ROLE }).where(inArray(users.roleId, ids)));
  await execRun(db.delete(rolePermissions).where(inArray(rolePermissions.roleId, ids)));
  await execRun(db.delete(roles).where(inArray(roles.id, ids)));
}

/**
 * Run after the plugin's capabilities are synced. Creates new roles with their capabilities,
 * updates labels, strips any capability outside the allowed set (also ones added in the roles
 * editor), and removes roles the plugin no longer declares (their users become subscribers).
 */
export async function syncPluginRoles(db: MayoDB, pluginSlug: string, declared: PluginRole[]): Promise<{ created: string[]; removed: string[] }> {
  const { rolePermissions, roles } = schemaFor(db);
  const allowed = await allowedFor(db, pluginSlug);
  for (const role of declared) {
    const bad = role.capabilities.filter((c) => !allowed(c));
    if (bad.length > 0) {
      throw new PluginRoleError(
        'ROLE_CAPABILITY_NOT_ALLOWED',
        `Role "${role.name}" may only have this plugin's own capabilities and the subscriber's; not allowed: ${bad.join(', ')}.`,
        400
      );
    }
  }
  const mine = new Set(await ownedPluginRoles(db, pluginSlug));
  const wanted = declared.map((r) => ({ ...r, id: pluginRoleId(pluginSlug, r.name) }));
  const ids = wanted.map((r) => r.id);
  const existing = ids.length ? await execAll(db.select({ id: roles.id }).from(roles).where(inArray(roles.id, ids))) : [];
  const taken = existing.map((r) => r.id).filter((id) => !mine.has(id));
  if (taken.length > 0) throw new PluginRoleError('ROLE_CONFLICT', `Role ${taken.join(', ')} already exists and does not belong to this plugin.`);

  const existingIds = new Set(existing.map((r) => r.id));
  const created: string[] = [];
  // Record each new role as soon as it exists, so a failure part-way does not
  // leave a role the retry then refuses as belonging to someone else.
  const recorded = new Set(mine);
  for (const role of wanted) {
    if (existingIds.has(role.id)) {
      await execRun(db.update(roles).set({ name: role.label, description: role.description ?? '' }).where(eq(roles.id, role.id)));
      // Keep the limit even if someone widened the role in the roles editor.
      const held = await execAll(db.select({ id: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, role.id)));
      const strip = held.map((h) => h.id).filter((p) => !allowed(p));
      if (strip.length) await execRun(db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, role.id), inArray(rolePermissions.permissionId, strip))));
      continue;
    }
    await execRun(db.insert(roles).values({ id: role.id, name: role.label, description: role.description ?? '', isSystem: false }));
    recorded.add(role.id);
    await saveOwned(db, pluginSlug, [...recorded]);
    for (const cap of new Set(role.capabilities)) await execRun(db.insert(rolePermissions).values({ roleId: role.id, permissionId: cap }));
    created.push(role.id);
  }
  const removed = [...mine].filter((id) => !ids.includes(id));
  await removeRoles(db, removed);
  await saveOwned(db, pluginSlug, ids);
  return { created, removed };
}

/** On uninstall: users of the plugin's roles become subscribers and the roles are deleted. */
export async function removePluginRoles(db: MayoDB, pluginSlug: string): Promise<string[]> {
  const ids = await ownedPluginRoles(db, pluginSlug);
  await removeRoles(db, ids);
  await saveOwned(db, pluginSlug, []);
  return ids;
}

/**
 * ctx.users.setRole: moves a user between subscriber and this plugin's own roles only.
 * `role` is the short name, or "subscriber".
 */
export async function setUserPluginRole(db: MayoDB, pluginSlug: string, userId: unknown, role: unknown): Promise<{ id: string; roleId: string }> {
  const { users } = schemaFor(db);
  if (typeof userId !== 'string' || userId.trim().length === 0 || userId.length > 100) throw new PluginRoleError('ROLE_CHANGE_FORBIDDEN', 'A user id is required.', 400);
  const mine = new Set(await ownedPluginRoles(db, pluginSlug));
  const next = role === FALLBACK_ROLE ? FALLBACK_ROLE : typeof role === 'string' ? pluginRoleId(pluginSlug, role) : '';
  if (next !== FALLBACK_ROLE && !mine.has(next)) throw new PluginRoleError('ROLE_CHANGE_FORBIDDEN', `Unknown role "${String(role)}": declare it in plugin.json "roles".`, 400);
  const user = await execGet(db.select({ id: users.id, roleId: users.roleId }).from(users).where(eq(users.id, userId)));
  if (!user) throw new PluginRoleError('ROLE_CHANGE_FORBIDDEN', 'User not found.', 404);
  if (user.roleId !== FALLBACK_ROLE && !mine.has(user.roleId)) {
    throw new PluginRoleError('ROLE_CHANGE_FORBIDDEN', `Plugins can only change the role of subscribers and users in their own roles (this user is "${user.roleId}").`, 403);
  }
  await execRun(db.update(users).set({ roleId: next }).where(eq(users.id, userId)));
  return { id: user.id, roleId: next };
}
