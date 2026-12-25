/**
 * @module services/auth/policy.ts
 * @description The one place that answers "may this actor do this?". REST middleware, the
 * plugin API and the AI tools call `can()` instead of comparing role ids.
 *
 * Related: AUTH-RBAC-001, AUTH-RBAC-002
 */

export interface PolicyActor {
  roleId: string;
  permissions: readonly string[];
}

/** Role that passes every check, including permissions added after the role was created. */
export const SUPER_ADMIN_ROLE_ID = 'super-admin';

/** True when the actor's role is the super-admin or holds `permission`. */
export function can(actor: PolicyActor | null | undefined, permission: string): boolean {
  if (!actor) return false;
  return actor.roleId === SUPER_ADMIN_ROLE_ID || actor.permissions.includes(permission);
}
