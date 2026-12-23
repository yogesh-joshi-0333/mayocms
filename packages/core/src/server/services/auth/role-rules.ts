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

  if (await roleHoldsMore(db, caller, targetRoleId)) {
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
 * A non-super-admin may not act on an account whose role holds permissions the caller lacks: setting its
 * password would hand the caller those permissions (the same rule as assigning that role).
 */
export async function canModifyTargetUser(db: MayoDB, caller: RoleCaller, targetRoleId: string): Promise<RoleCheckResult> {
  if (caller.roleId === 'super-admin') return { ok: true };
  if (targetRoleId === 'super-admin') {
    return {
      ok: false,
      status: 403,
      code: 'PRIVILEGE_ESCALATION',
      message: 'Only super-admin can modify a super-admin account.',
    };
  }
  if (await roleHoldsMore(db, caller, targetRoleId)) {
    return {
      ok: false,
      status: 403,
      code: 'PRIVILEGE_ESCALATION',
      message: 'You cannot modify an account whose role has permissions you do not hold.',
    };
  }
  return { ok: true };
}

/**
 * Checks whether `caller` may edit or delete the role itself. Taking permissions away from a stronger role would
 * lock out its users and make their accounts editable, so only a caller holding all of them may touch it.
 */
export async function canEditRole(db: MayoDB, caller: RoleCaller, roleId: string): Promise<RoleCheckResult> {
  if (caller.roleId === 'super-admin' || !(await roleHoldsMore(db, caller, roleId))) return { ok: true };
  return {
    ok: false,
    status: 403,
    code: 'PRIVILEGE_ESCALATION',
    message: 'You cannot change a role that has permissions you do not hold.',
  };
}

/** True when the role `roleId` has a permission that `caller` does not hold. */
async function roleHoldsMore(db: MayoDB, caller: RoleCaller, roleId: string): Promise<boolean> {
  const rolePerms = await execAll(
    db
      .select({ permissionId: rolePermissions.permissionId })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, roleId))
  );
  const callerPermSet = new Set(caller.permissions);
  return rolePerms.some((p) => !callerPermSet.has(p.permissionId));
}
