/**
 * @module services/auth/app-passwords.ts
 * @description Application passwords (Basic Auth) and scoped Bearer API tokens
 * (`mayo_pat_…`), hashed with SHA-256 at rest and shown once.
 *
 * Scopes: a credential created with `scopes` may only use those permissions,
 * intersected with the owner's current permissions on every request, so
 * demoting the owner shrinks the credential immediately. A credential with no
 * scopes (every one created before scopes existed) keeps the owner's full
 * permissions, as before. A scoped credential never presents the owner's
 * role: many routes check `roleId === 'super-admin'` directly, so presenting
 * it would bypass the scopes entirely.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, sql, count, gt, isNull, or, inArray } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { applicationPasswords, users } from '../../db/schema.js';
import { getPermissionsForRole, truncateIp, type AuthenticatedUser, AuthError } from './auth-service.js';
import { DEFAULT_PERMISSIONS } from '../installer/seeder.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export const BEARER_PREFIX = 'mayo_pat_';
export const SCOPED_ROLE_ID = 'scoped-token';
const SCOPE_RE = /^([a-z][a-z0-9_-]*:[a-z0-9_-]+|model:[a-z0-9_-]+:[a-z0-9_-]+)$/;
const KNOWN_SCOPES = new Set<string>(DEFAULT_PERMISSIONS.map((p) => p.id));

function generateToken24(): string {
  const bytes = randomBytes(24);
  let out = '';
  for (let i = 0; i < 24; i++) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return out;
}
function sha256(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
export type CredentialKind = 'app-password' | 'bearer';
export interface CreatedCredential {
  id: string; name: string; token: string; kind: CredentialKind;
  scopes: string[] | null; createdAt: string; expiresAt: string | null;
}

/**
 * Validates requested scopes against what the owner may grant. Super-admin may
 * grant any known permission (plus dynamic model scopes); anyone else only
 * permissions they hold. Dangerous scopes (users:manage etc.) are granted only
 * when listed explicitly, and creation requires the current password again.
 */
export function validateScopes(
  scopes: readonly string[],
  owner: { roleId: string; permissions: readonly string[] }
): { scopes: string[] } | { error: string } {
  const cleaned = [...new Set(scopes.map((s) => s.trim()).filter(Boolean))];
  if (cleaned.length === 0) return { error: 'Choose at least one scope.' };
  if (cleaned.length > 64) return { error: 'Too many scopes.' };
  for (const scope of cleaned) {
    if (!SCOPE_RE.test(scope)) return { error: `Unknown scope: ${scope}` };
    if (owner.roleId === 'super-admin') {
      if (!KNOWN_SCOPES.has(scope) && !scope.startsWith('model:')) return { error: `Unknown scope: ${scope}` };
    } else if (!owner.permissions.includes(scope)) {
      return { error: `You cannot grant a scope you do not hold: ${scope}` };
    }
  }
  return { scopes: cleaned };
}

/** Parses stored scopes; null = legacy unscoped. Malformed data fails closed (undefined). */
export function parseScopes(scopesJson: string | null): string[] | null | undefined {
  if (scopesJson === null) return null;
  try {
    const parsed: unknown = JSON.parse(scopesJson);
    if (!Array.isArray(parsed) || parsed.some((s) => typeof s !== 'string' || !SCOPE_RE.test(s))) return undefined;
    return parsed as string[];
  } catch {
    return undefined;
  }
}

/** Most live application passwords one account may hold; expired ones do not count. */
export const MAX_APPLICATION_PASSWORDS = 50;

export async function createApplicationPassword(
  db: MayoDB,
  userId: string,
  name: string,
  options: { expiresInDays?: number; kind?: CredentialKind; scopes?: string[] | null } = {}
): Promise<CreatedCredential> {
  const kind: CredentialKind = options.kind ?? 'app-password';
  const [live] = await execAll(
    db.select({ total: count() }).from(applicationPasswords).where(and(
      eq(applicationPasswords.userId, userId),
      or(isNull(applicationPasswords.expiresAt), gt(applicationPasswords.expiresAt, new Date().toISOString())),
    ))
  );
  if (Number(live?.total ?? 0) >= MAX_APPLICATION_PASSWORDS) {
    throw new AuthError(
      'APP_PASSWORD_LIMIT',
      `This account already has ${MAX_APPLICATION_PASSWORDS} application passwords. Remove one you no longer use first.`,
      409,
    );
  }
  const id = randomUUID();
  const token = kind === 'bearer' ? BEARER_PREFIX + randomBytes(32).toString('base64url') : generateToken24();
  const now = new Date();
  const nowIso = now.toISOString();
  // Bearer tokens expire by default (90d; route caps at 365). App passwords: no expiry unless asked, as before.
  const expiresInDays = options.expiresInDays ?? (kind === 'bearer' ? 90 : undefined);
  const expiresAt = expiresInDays === undefined ? null
    : new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
  const scopes = options.scopes ?? null;
  await execRun(db.insert(applicationPasswords).values({
    id, userId, name: name.trim(), tokenHash: sha256(token), kind,
    scopesJson: scopes === null ? null : JSON.stringify(scopes), expiresAt, createdAt: nowIso,
  }));
  return { id, name: name.trim(), token, kind, scopes, createdAt: nowIso, expiresAt };
}

export async function listApplicationPasswords(db: MayoDB, userId: string) {
  const rows = await execAll(
    db
      .select({
        id: applicationPasswords.id,
        name: applicationPasswords.name,
        kind: applicationPasswords.kind,
        scopesJson: applicationPasswords.scopesJson,
        expiresAt: applicationPasswords.expiresAt,
        lastUsedAt: applicationPasswords.lastUsedAt,
        createdAt: applicationPasswords.createdAt,
      })
      .from(applicationPasswords)
      .where(eq(applicationPasswords.userId, userId))
      .orderBy(desc(applicationPasswords.createdAt))
      .limit(500)
  );
  const now = Date.now();
  return rows.map(({ scopesJson, ...row }) => ({
    ...row,
    kind: (row.kind === 'bearer' ? 'bearer' : 'app-password') as CredentialKind,
    scopes: parseScopes(scopesJson) ?? null,
    // A malformed expiry counts as expired, matching verification.
    expired: row.expiresAt ? !(Date.parse(row.expiresAt) > now) : false,
  }));
}


export type ExtendApplicationPasswordResult =
  | { ok: true; id: string; name: string; expiresAt: string }
  | { ok: false; code: 'NOT_FOUND' | 'NO_EXPIRY' | 'EXPIRED' | 'TOO_FAR' };

/**
 * Pushes a live expiry later by `days`. A password with no expiry stays
 * that way (nothing to extend), and an expired or malformed expiry is
 * never revived — make a new password instead. The result may not land
 * more than 3650 days from now, matching the creation limit.
 */
export async function extendApplicationPassword(
  db: MayoDB,
  userId: string,
  id: string,
  days: number
): Promise<ExtendApplicationPasswordResult> {
  const row = await execGet(
    db
      .select({ id: applicationPasswords.id, name: applicationPasswords.name, kind: applicationPasswords.kind, expiresAt: applicationPasswords.expiresAt })
      .from(applicationPasswords)
      .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId)))
  );
  // Bearer tokens cap at 365 days when made; extending one here (up to 3650
  // days) would walk straight past that cap, so it is not an app password here.
  if (!row || row.kind === 'bearer') return { ok: false, code: 'NOT_FOUND' };
  if (!row.expiresAt) return { ok: false, code: 'NO_EXPIRY' };
  const current = Date.parse(row.expiresAt);
  const now = Date.now();
  if (!Number.isFinite(current) || current <= now) return { ok: false, code: 'EXPIRED' };
  const next = current + days * 24 * 60 * 60 * 1000;
  if (next > now + 3650 * 24 * 60 * 60 * 1000) return { ok: false, code: 'TOO_FAR' };
  const expiresAt = new Date(next).toISOString();
  await execRun(
    db
      .update(applicationPasswords)
      .set({ expiresAt })
      .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId)))
  );
  return { ok: true, id: row.id, name: row.name, expiresAt };
}

export async function revokeApplicationPassword(db: MayoDB, userId: string, id: string): Promise<boolean> {
  const existing = await execGet(db.select({ id: applicationPasswords.id }).from(applicationPasswords)
    .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId))));
  if (!existing) return false;
  await execRun(
    db
      .delete(applicationPasswords)
      .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId)))
  );
  return true;
}

/** Rotates: old secret stops at once; new one (same name/kind/scopes/expiry) returned once. */
export async function rotateApplicationPassword(db: MayoDB, userId: string, id: string): Promise<CreatedCredential | null> {
  const row = await execGet(db.select().from(applicationPasswords)
    .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId))));
  if (!row) return null;
  const kind: CredentialKind = row.kind === 'bearer' ? 'bearer' : 'app-password';
  const token = kind === 'bearer' ? BEARER_PREFIX + randomBytes(32).toString('base64url') : generateToken24();
  // Rotating an already-expired credential must not hand back a dead secret:
  // bearer tokens get a fresh 90 days, an expired app password loses its expiry
  // (the same as creating one without asking for an expiry).
  const expired = row.expiresAt !== null && !(Date.parse(row.expiresAt) > Date.now());
  const expiresAt = expired
    ? kind === 'bearer' ? new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString() : null
    : row.expiresAt;
  await execRun(db.update(applicationPasswords)
    .set({ tokenHash: sha256(token), lastUsedAt: null, lastUsedIp: null, expiresAt })
    .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId))));
  return { id: row.id, name: row.name, token, kind, scopes: parseScopes(row.scopesJson) ?? null, createdAt: row.createdAt, expiresAt };
}

export interface CredentialUser extends AuthenticatedUser {
  appPasswordName: string; appPasswordId: string;
  credentialScopes: string[] | null; credentialKind: CredentialKind;
  /**
   * The owner's real role, for policy checks that must follow the owner
   * (the MFA enrolment gate). A scoped credential's `roleId` is
   * SCOPED_ROLE_ID so direct role checks cannot bypass its scopes; without
   * this field that also hid the owner from `mfa_required_roles`.
   * Never put it on the session user: routes must not see the owner role.
   */
  ownerRoleId: string;
}

async function userForCredential(
  db: MayoDB,
  row: { id: string; userId: string; name: string; kind: string; scopesJson: string | null; expiresAt: string | null },
  ip: string | undefined
): Promise<CredentialUser | null> {
  if (row.expiresAt) {
    const expiresMs = Date.parse(row.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;
  }
  const scopes = parseScopes(row.scopesJson);
  if (scopes === undefined) return null;
  const user = await execGet(db.select().from(users).where(eq(users.id, row.userId)));
  if (!user || user.status !== 'active') return null;
  const ownerPermissions = await getPermissionsForRole(db, user.roleId);
  const permissions = scopes === null ? ownerPermissions
    : user.roleId === 'super-admin' ? scopes
    : scopes.filter((s) => ownerPermissions.includes(s));
  await execRun(db.update(applicationPasswords)
    .set({ lastUsedAt: new Date().toISOString(), lastUsedIp: truncateIp(ip ?? null) })
    .where(eq(applicationPasswords.id, row.id)));
  return {
    id: user.id, username: user.username, email: user.email, displayName: user.displayName,
    avatarUrl: user.avatarUrl ?? null,
    roleId: scopes === null ? user.roleId : SCOPED_ROLE_ID,
    ownerRoleId: user.roleId,
    permissions, appPasswordName: row.name, appPasswordId: row.id,
    credentialScopes: scopes, credentialKind: row.kind === 'bearer' ? 'bearer' : 'app-password',
  };
}

export async function verifyBasicAuthAppPassword(db: MayoDB, authHeader: string | undefined, ip?: string): Promise<CredentialUser | null> {
  if (!authHeader || !authHeader.startsWith('Basic ')) return null;
  let decoded = '';
  try { decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8'); } catch { return null; }
  const colonIdx = decoded.indexOf(':');
  if (colonIdx <= 0) return null;
  const username = decoded.slice(0, colonIdx).trim();
  // People copy these in groups of four with spaces; the spaces are not part of it.
  const token = decoded.slice(colonIdx + 1).replace(/\s+/g, '');
  if (!username || !token) return null;

  const user = await execGet(db.select().from(users).where(sql`lower(${users.username}) = ${username.toLowerCase()}`));
  if (!user || user.status !== 'active') return null;
  const match = await execGet(db.select().from(applicationPasswords)
    .where(and(eq(applicationPasswords.userId, user.id), eq(applicationPasswords.tokenHash, sha256(token)))));
  if (!match || match.kind === 'bearer') return null;
  return userForCredential(db, match, ip);
}

export function isBearerApiTokenHeader(authHeader: string | undefined): boolean {
  return /^Bearer\s+mayo_pat_\S+$/i.test(authHeader ?? '');
}

/** An application password named "AI …" marks its caller as an AI client. */
export function isAiAppPasswordName(name: string): boolean {
  return /^ai\b/i.test(name.trim());
}

/** True when a live (not expired) application password already uses this name, in any letter case. */
export async function hasLiveApplicationPasswordWithName(
  db: MayoDB,
  userId: string,
  name: string,
  nowMs: number = Date.now()
): Promise<boolean> {
  const wanted = name.trim().toLowerCase();
  const rows = await execAll(
    db
      .select({ name: applicationPasswords.name, expiresAt: applicationPasswords.expiresAt })
      .from(applicationPasswords)
      .where(eq(applicationPasswords.userId, userId))
  );
  return rows.some((row) => {
    if (row.name.trim().toLowerCase() !== wanted) return false;
    if (!row.expiresAt) return true;
    const expiresMs = Date.parse(row.expiresAt);
    return Number.isFinite(expiresMs) && expiresMs > nowMs;
  });
}

/** Deletes the caller's own expired application passwords; live ones stay. Returns how many went. */
export async function deleteExpiredApplicationPasswords(db: MayoDB, userId: string, now = new Date()): Promise<number> {
  const rows = await execAll(
    db.select({ id: applicationPasswords.id, expiresAt: applicationPasswords.expiresAt })
      .from(applicationPasswords).where(eq(applicationPasswords.userId, userId))
  );
  const expired = rows.filter((r) => {
    if (!r.expiresAt) return false;
    const at = Date.parse(r.expiresAt);
    return Number.isFinite(at) && at <= now.getTime();
  }).map((r) => r.id);
  if (expired.length) {
    await execRun(db.delete(applicationPasswords).where(and(eq(applicationPasswords.userId, userId), inArray(applicationPasswords.id, expired))));
  }
  return expired.length;
}


export async function countLiveApplicationPasswords(db: MayoDB, userId: string, nowMs: number = Date.now()): Promise<number> {
  const rows = await execAll(db.select({ expiresAt: applicationPasswords.expiresAt }).from(applicationPasswords)
    .where(eq(applicationPasswords.userId, userId)));
  return rows.filter((r) => !r.expiresAt || Date.parse(r.expiresAt) > nowMs).length;
}

export async function endAllApplicationPasswords(db: MayoDB, userId: string): Promise<number> {
  const rows = await execAll(db.select({ id: applicationPasswords.id }).from(applicationPasswords)
    .where(eq(applicationPasswords.userId, userId)));
  if (rows.length) await execRun(db.delete(applicationPasswords).where(eq(applicationPasswords.userId, userId)));
  return rows.length;
}

export async function renameApplicationPassword(
  db: MayoDB, userId: string, id: string, name: string
): Promise<{ id: string; name: string; duplicateName: boolean } | null> {
  const row = await execGet(db.select({ id: applicationPasswords.id }).from(applicationPasswords)
    .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId))));
  if (!row) return null;
  const clean = name.trim();
  await execRun(db.update(applicationPasswords).set({ name: clean })
    .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId))));
  const others = await execAll(db.select({ id: applicationPasswords.id, name: applicationPasswords.name, expiresAt: applicationPasswords.expiresAt })
    .from(applicationPasswords).where(eq(applicationPasswords.userId, userId)));
  const now = Date.now();
  const duplicateName = others.some((o) => o.id !== id && o.name.trim().toLowerCase() === clean.toLowerCase()
    && (!o.expiresAt || Date.parse(o.expiresAt) > now));
  return { id, name: clean, duplicateName };
}

export async function verifyBearerApiToken(db: MayoDB, authHeader: string | undefined, ip?: string): Promise<CredentialUser | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(authHeader ?? '')?.[1];
  if (!token || !token.startsWith(BEARER_PREFIX)) return null;
  const match = await execGet(db.select().from(applicationPasswords)
    .where(eq(applicationPasswords.tokenHash, sha256(token))));
  if (!match || match.kind !== 'bearer') return null;
  return userForCredential(db, match, ip);
}

