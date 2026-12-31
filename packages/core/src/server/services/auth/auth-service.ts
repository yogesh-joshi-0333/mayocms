/**
 * @module services/auth/auth-service.ts
 * @description Authentication and session lifecycle management for mayo.
 *
 * Related: TASK-201, FR-AUTH-001, FR-AUTH-002, modules/auth-and-rbac.md
 */

import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { and, asc, desc, eq, inArray, lt, ne, or, sql, isNotNull } from 'drizzle-orm';
import { getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { getSiteDir } from '../../config/paths.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import type { users as usersSchema } from '../../db/schema.js';
import { verifyDummyPassword, verifyPassword } from './password.js';
import { getEnvConfig } from '../../config/env.js';

export function getSessionCookieName(): string {
  return getEnvConfig().SESSION_COOKIE_NAME;
}

export function getSessionTtlMs(): number {
  return getEnvConfig().SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
}

/** Idle limit in ms (SESSION_IDLE_TIMEOUT_HOURS); 0 = off, only the TTL ends a session. */
export function getSessionIdleTimeoutMs(): number {
  return getEnvConfig().SESSION_IDLE_TIMEOUT_HOURS * 60 * 60 * 1000;
}

/** last_seen_at is refreshed at most this often, so resolving a session is not a write every request. */
const LAST_SEEN_REFRESH_MS = 5 * 60 * 1000;

/** Stored timestamps are ISO 8601 UTC, except legacy CURRENT_TIMESTAMP defaults ("YYYY-MM-DD HH:MM:SS", UTC). */
function parseStoredTime(value: string | null): number {
  if (!value) return Number.NaN;
  return Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
}

export const SESSION_COOKIE_NAME = 'mayo_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (default fallback)

export interface AuthenticatedUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  roleId: string;
  permissions: string[];
}

export interface UserSession {
  sessionId: string;
  user: AuthenticatedUser;
  expiresAt: Date;
  /** An AI client: `X-Mayo-AI` header or an application password named "AI …". */
  aiClient?: boolean;
  /** The application password used, when the caller signed in with one (per-token limits). */
  appPasswordId?: string;
  /** Scopes of the API credential used; undefined for browser sessions and legacy unscoped credentials. */
  credentialScopes?: string[];
}

export class AuthError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 401) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** Said only after the right password, so it tells a stranger nothing about who has an account. */
export function accountNotActiveError(status: string | undefined): AuthError {
  return new AuthError(
    'AUTH_ACCOUNT_DISABLED',
    status === 'pending'
      ? 'Your account is not confirmed yet. Open the link in the email we sent you, or ask the site owner to approve your account.'
      : 'Your account is switched off. Ask the site owner to switch it on again.',
    403
  );
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export async function getPermissionsForRole(db: MayoDB, roleId: string): Promise<string[]> {
  const { rolePermissions } = schemaFor(db);
  const rows = await execAll(
    db
      .select({ permissionId: rolePermissions.permissionId })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, roleId))
  );

  return rows.map((r) => r.permissionId);
}

/**
 * Authenticates a user by email or username and creates a persistent DB session.
 */
/** Checks email/username + password and account status. Returns the user row; creates no session. */
export async function verifyCredentials(
  db: MayoDB,
  params: { identifier: string; password: string } // identifier: email or username
): Promise<typeof usersSchema.$inferSelect> {
  const { users } = schemaFor(db);
  const normalized = params.identifier.trim().toLowerCase();

  // One identity in any letter case, on every database: SQLite compares
  // case-sensitively while MySQL's default collation does not, and older or
  // imported rows may hold a mixed-case email.
  const user = await execGet(
    db
      .select()
      .from(users)
      .where(or(sql`lower(${users.email}) = ${normalized}`, sql`lower(${users.username}) = ${normalized}`))
  );

  if (!user) {
    await verifyDummyPassword(params.password);
    throw new AuthError('AUTH_INVALID_CREDENTIALS', 'Invalid email or password provided.', 401);
  }

  const isValid = await verifyPassword(user.passwordHash, params.password);
  if (!isValid) {
    throw new AuthError('AUTH_INVALID_CREDENTIALS', 'Invalid email or password provided.', 401);
  }

  if (user.status !== 'active') {
    throw accountNotActiveError(user.status);
  }

  return user;
}

/** Creates a session for an already-authenticated user. */
export async function createUserSession(
  db: MayoDB,
  user: typeof usersSchema.$inferSelect,
  params: { ipAddress?: string; userAgent?: string } = {}
): Promise<UserSession> {
  const { sessions } = schemaFor(db);
  const sessionId = generateSessionToken();
  const sessionIdHash = hashSessionToken(sessionId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + getSessionTtlMs());

  await enforceSessionCap(db, user.id);
  await execRun(
    db.insert(sessions).values({
      id: sessionIdHash,
      userId: user.id,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
      expiresAt: expiresAt.toISOString(),
      lastSeenAt: now.toISOString(),
      createdAt: now.toISOString(),
    })
  );

  const perms = await getPermissionsForRole(db, user.roleId);

  return {
    sessionId,
    expiresAt,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl ?? null,
      roleId: user.roleId,
      permissions: perms,
    },
  };
}

/**
 * Resolves and validates an active session token. Returns null if missing, expired, or inactive.
 */
export async function resolveSession(db: MayoDB, sessionId: string | undefined): Promise<UserSession | null> {
  if (!sessionId || sessionId.length < 16) {
    return null;
  }

  const { sessions, users } = schemaFor(db);
  const sessionIdHash = hashSessionToken(sessionId);
  const row = await execGet(
    db
      .select({
        sessionId: sessions.id,
        expiresAt: sessions.expiresAt,
        lastSeenAt: sessions.lastSeenAt,
        createdAt: sessions.createdAt,
        userId: users.id,
        username: users.username,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        roleId: users.roleId,
        status: users.status,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(eq(sessions.id, sessionIdHash))
  );

  if (!row) {
    return null;
  }

  const expiresAt = new Date(row.expiresAt);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    // Clean up expired session lazily
    await execRun(db.delete(sessions).where(eq(sessions.id, sessionIdHash)));
    return null;
  }

  if (row.status !== 'active') {
    return null;
  }

  // Idle timeout: a session unused for longer than the limit ends now, inside its TTL.
  // Rows from before last_seen_at existed count from their creation time.
  const lastSeenMs = parseStoredTime(row.lastSeenAt ?? row.createdAt);
  const idleMs = getSessionIdleTimeoutMs();
  // With the idle limit on, an unreadable last-seen/creation time fails closed
  // (like a malformed expiresAt above) instead of being refreshed as fresh.
  if (idleMs > 0 && (!Number.isFinite(lastSeenMs) || lastSeenMs + idleMs <= Date.now())) {
    await execRun(db.delete(sessions).where(eq(sessions.id, sessionIdHash)));
    return null;
  }
  if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs >= LAST_SEEN_REFRESH_MS) {
    await execRun(
      db.update(sessions).set({ lastSeenAt: new Date().toISOString() }).where(eq(sessions.id, sessionIdHash))
    );
  }

  const perms = await getPermissionsForRole(db, row.roleId);

  return {
    sessionId: row.sessionId,
    expiresAt,
    user: {
      id: row.userId,
      username: row.username,
      email: row.email,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl ?? null,
      roleId: row.roleId,
      permissions: perms,
    },
  };
}

/**
 * Revokes a session from the database.
 */
export async function revokeSession(db: MayoDB, sessionId: string): Promise<void> {
  const { sessions } = schemaFor(db);
  await execRun(db.delete(sessions).where(eq(sessions.id, hashSessionToken(sessionId))));
}

/**
 * Removes all expired sessions from the database.
 */
export async function cleanupExpiredSessions(db: MayoDB): Promise<void> {
  const { sessions } = schemaFor(db);
  await execRun(db.delete(sessions).where(lt(sessions.expiresAt, new Date().toISOString())));
  const idleMs = getSessionIdleTimeoutMs();
  if (idleMs > 0) {
    const cutoffMs = Date.now() - idleMs;
    await execRun(db.delete(sessions).where(lt(sessions.lastSeenAt, new Date(cutoffMs).toISOString())));
    // Rows from before last_seen_at existed count from creation (resolveSession
    // does the same); their legacy timestamp format cannot be compared as text.
    const rows = await execAll<{ id: string; lastSeenAt: string | null; createdAt: string }>(
      db.select({ id: sessions.id, lastSeenAt: sessions.lastSeenAt, createdAt: sessions.createdAt }).from(sessions)
    );
    const ids = rows
      .filter((r) => !r.lastSeenAt)
      .filter((r) => {
        const seen = parseStoredTime(r.createdAt);
        return !Number.isFinite(seen) || seen <= cutoffMs;
      })
      .map((r) => r.id);
    if (ids.length > 0) await execRun(db.delete(sessions).where(inArray(sessions.id, ids)));
  }
}

/**
 * Sweeps emailed-link tokens that can never work again: expired ones, and
 * spent ones a week after use. Live links are untouched. Without this the
 * table only grows (every reset, invite and verification leaves a row).
 */
export async function cleanupExpiredAuthTokens(db: MayoDB, now: Date = new Date()): Promise<void> {
  const { passwordResetTokens } = schemaFor(db);
  await execRun(db.delete(passwordResetTokens).where(lt(passwordResetTokens.expiresAt, now.toISOString())));
  const spentBefore = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  await execRun(
    db
      .delete(passwordResetTokens)
      .where(and(isNotNull(passwordResetTokens.usedAt), lt(passwordResetTokens.usedAt, spentBefore)))
  );
}

/** Sweeps expired sessions now and then every `intervalMs` (default 6 h). Returns a stop function. */
export function startSessionCleanup(intervalMs: number = 6 * 60 * 60 * 1000): () => void {
  const sweep = () => {
    try {
      const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
      const { db } = getDatabase(dbPath);
      void Promise.all([cleanupExpiredSessions(db), cleanupExpiredAuthTokens(db)]).catch(() => {
        // Next sweep retries; an expired row is harmless because resolveSession rejects it.
      });
    } catch {
      // Database not created yet (before setup).
    }
  };
  sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}


/** Most sessions one account may hold; the oldest are signed out to make room. */
export const MAX_SESSIONS_PER_USER = 20;

/** Public handle for a session row: a prefix of the stored hash, never usable as a cookie. */
const publicSessionId = (hash: string): string => hash.slice(0, 16);

async function enforceSessionCap(db: MayoDB, userId: string): Promise<void> {
  const { sessions } = schemaFor(db);
  // Dead sessions never count against the cap (or push a live one out).
  await execRun(
    db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date().toISOString())))
  );
  const rows = await execAll<{ id: string }>(
    db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .orderBy(asc(sessions.createdAt), asc(sessions.id))
  );
  const excess = rows.length - (MAX_SESSIONS_PER_USER - 1);
  if (excess > 0) {
    await execRun(db.delete(sessions).where(inArray(sessions.id, rows.slice(0, excess).map((r) => r.id))));
  }
}

/** Active sessions for a user. IP is truncated (last IPv4 octet / IPv6 tail hidden). */
export async function listUserSessions(db: MayoDB, userId: string, currentToken: string) {
  const { sessions } = schemaFor(db);
  const currentHash = currentToken ? hashSessionToken(currentToken) : '';
  const rows = await execAll<{ id: string; ipAddress: string | null; userAgent: string | null; createdAt: string; expiresAt: string; lastSeenAt: string | null }>(
    db
      .select({ id: sessions.id, ipAddress: sessions.ipAddress, userAgent: sessions.userAgent, createdAt: sessions.createdAt, expiresAt: sessions.expiresAt, lastSeenAt: sessions.lastSeenAt })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .orderBy(desc(sessions.createdAt))
  );
  const nowMs = Date.now();
  const idleMs = getSessionIdleTimeoutMs();
  return rows
    .filter((r) => {
      if (new Date(r.expiresAt).getTime() <= nowMs) return false;
      // A session past the idle limit is already signed out; do not list it.
      if (idleMs > 0) {
        const seen = parseStoredTime(r.lastSeenAt ?? r.createdAt);
        if (!Number.isFinite(seen) || seen + idleMs <= nowMs) return false;
      }
      return true;
    })
    .map((r) => ({
      id: publicSessionId(r.id),
      current: r.id === currentHash,
      device: (r.userAgent ?? 'Unknown device').slice(0, 300),
      ip: truncateIp(r.ipAddress),
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      lastSeenAt: r.lastSeenAt ?? r.createdAt,
    }));
}

export function truncateIp(ip: string | null): string | null {
  if (!ip) return null;
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}:…`;
  const parts = ip.split('.');
  // Not an IPv4 address (a proxy placeholder such as "unknown"): say nothing.
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  return `${parts.slice(0, 3).join('.')}.x`;
}

/** Revokes one of the user's sessions by its public id (never the current one). Returns true if removed. */
export async function revokeUserSession(db: MayoDB, userId: string, publicId: string, currentToken: string): Promise<boolean> {
  const { sessions } = schemaFor(db);
  const currentHash = currentToken ? hashSessionToken(currentToken) : '';
  const rows = await execAll<{ id: string }>(db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)));
  const target = rows.find((r) => publicSessionId(r.id) === publicId && r.id !== currentHash);
  if (!target) return false;
  await execRun(db.delete(sessions).where(and(eq(sessions.id, target.id), eq(sessions.userId, userId))));
  return true;
}

/** Signs the user out everywhere except the current session. Answers how many sessions were ended. */
export async function revokeOtherSessions(db: MayoDB, userId: string, currentToken: string): Promise<number> {
  const { sessions } = schemaFor(db);
  const where = and(eq(sessions.userId, userId), ne(sessions.id, hashSessionToken(currentToken)));
  const rows = await execAll<{ id: string }>(db.select({ id: sessions.id }).from(sessions).where(where));
  if (rows.length > 0) await execRun(db.delete(sessions).where(where));
  return rows.length;
}
