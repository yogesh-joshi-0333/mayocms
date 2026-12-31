/**
 * @module services/auth/mfa-policy.ts
 * @description Site setting `mfa_required_roles` (JSON array or comma list of role ids). A signed-in user whose
 * role is listed but who has no authenticator enabled may only reach /api/v1/auth/* until they enrol.
 * Related: AUTH-MFA-001
 */
import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { schemaFor } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';
import { isTotpEnabled } from './totp-service.js';

const CACHE_MS = 10_000;
let cache: { at: number; roles: string[] } | null = null;

/** Drops the cached setting (call after changing it, and in tests). */
export function resetMfaPolicyCache(): void {
  cache = null;
}

export function parseRequiredRoles(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const text = raw.trim();
  if (!text) return [];
  try {
    const v: unknown = JSON.parse(text);
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.length > 0);
  } catch {
    /* fall through to comma list */
  }
  return text.split(',').map((s) => s.trim()).filter(Boolean);
}

export async function getMfaRequiredRoles(db: MayoDB): Promise<string[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.roles;
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select({ v: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'mfa_required_roles')));
  const roles = parseRequiredRoles(row?.v);
  cache = { at: Date.now(), roles };
  return roles;
}

/** True when this user's role requires 2FA and they have not enrolled. */
export async function mustEnrolMfa(
  db: MayoDB,
  user: { id: string; roleId: string; ownerRoleId?: string }
): Promise<boolean> {
  const roles = await getMfaRequiredRoles(db);
  // A scoped credential presents roleId 'scoped-token'; the gate follows
  // the credential owner's role, so scoping a credential cannot skip it.
  if (!roles.includes(user.ownerRoleId ?? user.roleId)) return false;
  return !(await isTotpEnabled(db, user.id));
}
