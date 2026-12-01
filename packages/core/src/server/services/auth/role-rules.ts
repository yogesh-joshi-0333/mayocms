import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { rolePermissions } from '../../db/schema.js';

export interface RoleCaller {
  roleId: string;
  permissions: string[];
}

export interface RoleCheckResult {
  ok: boolean;
  status?: number;
  code?: string;
  message?: string;
}

/**
 * Checks whether `caller` is allowed to grant `addedPermissions` (new permissions minus existing ones).
 * Non-super-admin callers may only add permissions they already hold, and never `users:manage`.
 */
export function checkAddedPermissions(caller: RoleCaller, addedPermissions: string[]): RoleCheckResult {
  if (caller.roleId === 'super-admin') return { ok: true };
  if (addedPermissions.length === 0) return { ok: true };

  const callerPermSet = new Set(caller.permissions);
  if (addedPermissions.includes('users:manage') || addedPermissions.some((p) => !callerPermSet.has(p))) {
    return {
      ok: false,
      status: 403,
      code: 'PRIVILEGE_ESCALATION',
      message: 'You cannot grant permissions you do not hold (only super-admin can grant users:manage).',
    };
  }
  return { ok: true };
}

/**
 * Checks whether `caller` may assign `targetRoleId` to a user (create, invite, or role change).
 * Non-super-admin callers cannot assign `super-admin` or any role holding permissions they lack.
 */
export async function canAssignRole(
  db: MayoDB,
  caller: RoleCaller,
  targetRoleId: string
): Promise<RoleCheckResult> {
  if (caller.roleId === 'super-admin') return { ok: true };
  if (targetRoleId === 'super-admin') {
    return {
      ok: false,
      status: 403,
      code: 'PRIVILEGE_ESCALATION',
      message: 'Only super-admin can assign the super-admin role.',
    };
  }

  const targetPerms = await execAll(
    db
      .select({ permissionId: rolePermissions.permissionId })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, targetRoleId))
  );
  const callerPermSet = new Set(caller.permissions);
  if (targetPerms.some((p) => !callerPermSet.has(p.permissionId))) {
    return {
      ok: false,
      status: 403,
      code: 'PRIVILEGE_ESCALATION',
      message: 'You cannot assign a role with permissions you do not hold.',
    };
  }
  return { ok: true };
}

/**
 * Checks whether `caller` may edit, suspend, delete, or change the role of a user with `targetRoleId`.
 */
export function canModifyTargetUser(caller: RoleCaller, targetRoleId: string): RoleCheckResult {
  if (targetRoleId === 'super-admin' && caller.roleId !== 'super-admin') {
    return {
      ok: false,
      status: 403,
      code: 'PRIVILEGE_ESCALATION',
      message: 'Only super-admin can modify a super-admin account.',
    };
  }
  return { ok: true };
}
